const { fork } = require("node:child_process")
const { randomUUID } = require("node:crypto")
const { once } = require("node:events")
const { connect: tcpConnect, createServer: tcpServer } = require("node:net")
const os = require("node:os")
const path = require("node:path")
const { setTimeout: wait } = require("node:timers/promises")
const { parseArgs } = require("node:util")
const Redis = require("ioredis")
const { io } = require("socket.io-client")

const ROOM_SIZE = 10
const ACK_TIMEOUT = 4000
const FAULT_DELAY = 40

function settings() {
  const { values } = parseArgs({ options: {
    mode: { type: "string", default: "memory" }, clients: { type: "string", default: "10" },
    seconds: { type: "string", default: "15" }, faults: { type: "boolean", default: false }
  } })
  const clients = Number(values.clients)
  const seconds = Number(values.seconds)
  if (!["memory", "redis"].includes(values.mode) || !Number.isInteger(clients) || clients < 2 || clients > 100 ||
    !Number.isInteger(seconds) || seconds < 5 || seconds > 120) {
    throw new Error("Use --mode memory|redis, --clients 2–100, --seconds 5–120, and optionally --faults.")
  }
  let redisUrl
  if (values.mode === "redis") {
    const url = new URL(process.env.REDIS_TEST_URL || "redis://127.0.0.1:6379")
    if (!["redis:", "rediss:"].includes(url.protocol) || !["127.0.0.1", "[::1]"].includes(url.hostname)) {
      throw new Error("The benchmark accepts only a loopback Redis endpoint.")
    }
    redisUrl = url.href
  }
  return { mode: values.mode, clients, seconds, faults: values.faults, redisUrl, prefix: "wp-load-" + randomUUID() }
}

function childMessage(child, type) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error(`Timed out waiting for benchmark backend (${type}).`)), 8000)
    function finish(error, value) {
      clearTimeout(timeout)
      child.off("message", onMessage)
      child.off("exit", onExit)
      child.off("error", finish)
      if (error) reject(error)
      else resolve(value)
    }
    function onMessage(message) { if (message.type === type) finish(null, message) }
    function onExit() { finish(new Error("Benchmark backend exited early.")) }
    child.on("message", onMessage)
    child.once("exit", onExit)
    child.once("error", finish)
  })
}

async function boot(options, children) {
  const child = fork(path.join(__dirname, "serverProcess.js"), {
    env: { ...process.env, STORAGE_MODE: options.mode, REDIS_URL: options.redisUrl ?? "", REDIS_PREFIX: options.prefix,
      PORT: "3000", ALLOWED_FRONTEND_ORIGINS: "http://127.0.0.1:5173", ROOM_CAPACITY: String(ROOM_SIZE),
      RECONNECT_GRACE_MS: "30000", RATE_CONNECTION_PER_MINUTE: "300", RATE_SESSION_PER_MINUTE: "150",
      RATE_JOIN_IP_PER_MINUTE: "150", RATE_CREATE_IP_PER_MINUTE: "30" }
  })
  children.push(child)
  const { url } = await childMessage(child, "listening")
  return { child, url }
}

async function askNode(node, type, response) {
  const reply = childMessage(node.child, response)
  node.child.send({ type })
  return reply
}

async function delayedProxy(url) {
  const port = Number(new URL(url).port)
  const connections = new Set()
  const server = tcpServer(client => {
    const upstream = tcpConnect(port, "127.0.0.1")
    const timers = new Set()
    connections.add(client)
    for (const [socket, peer] of [[client, upstream], [upstream, client]]) {
      socket.on("data", chunk => {
        const timer = setTimeout(() => {
          timers.delete(timer)
          if (!peer.destroyed) peer.write(chunk)
        }, FAULT_DELAY)
        timers.add(timer)
      })
      socket.on("error", () => peer.destroy())
      socket.on("close", () => {
        connections.delete(client)
        for (const timer of timers) clearTimeout(timer)
        peer.destroy()
      })
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return { url: `http://127.0.0.1:${server.address().port}`,
    close() { for (const socket of connections) socket.destroy(); server.close() } }
}

async function connectSocket(socket) {
  const start = performance.now()
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error("CONNECT_TIMEOUT")), ACK_TIMEOUT)
    function finish(error) {
      clearTimeout(timeout)
      socket.off("connect", finish)
      socket.off("connect_error", finish)
      if (error) reject(error)
      else resolve()
    }
    socket.once("connect", finish)
    socket.once("connect_error", finish)
    socket.connect()
  })
  return performance.now() - start
}

function quantiles(values) {
  if (!values.length) return null
  const ordered = [...values].sort((left, right) => left - right)
  const at = fraction => Number(ordered[Math.ceil(fraction * ordered.length) - 1].toFixed(2))
  return { n: values.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }
}

async function redisStats(redis) {
  if (!redis) return null
  const [cpu, memory, server] = await Promise.all([redis.info("cpu"), redis.info("memory"), redis.info("server")])
  const info = Object.fromEntries((cpu + memory + server).split(/\r?\n/).filter(line => line.includes(":")).map(line => line.split(/:(.*)/s, 2)))
  const [aof, save] = await Promise.all(["appendonly", "save"].map(setting => redis.config("GET", setting).catch(() => null)))
  return { cpuSeconds: Number(info.used_cpu_sys) + Number(info.used_cpu_user), rssMiB: Number(info.used_memory_rss) / 1024 ** 2,
    version: info.redis_version, persistence: { appendonly: aof?.[1] ?? null, save: save?.[1] ?? null } }
}

async function removeRunKeys(redis, prefix) {
  if (!redis) return
  let cursor = "0"
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", `${prefix}:v1:*`, "COUNT", 100)
    if (keys.length) await redis.unlink(...keys)
    cursor = next
  } while (cursor !== "0")
}

async function run(options) {
  const children = []
  const allSockets = []
  const actions = new Map()
  const errors = {}
  const connections = []
  const joins = []
  let sessionCount = 0
  let proxy
  let redis
  let recovered
  let actionId = 0

  function recordError(stage, code) {
    const key = `${stage}:${code}`
    errors[key] = (errors[key] ?? 0) + 1
  }

  async function send(stage, client, event, payload) {
    const start = performance.now()
    try {
      const response = await client.socket.timeout(ACK_TIMEOUT).emitWithAck(event, payload)
      if (response.ok) return { response, ms: performance.now() - start }
      recordError(stage, response.error.code)
    } catch {
      recordError(stage, "NO_ACK")
    }
    return null
  }

  function receive(key, clientId) {
    const action = actions.get(key)
    if (action?.expected.has(clientId) && !action.received.has(clientId)) {
      action.received.set(clientId, performance.now() - action.start)
    }
  }

  async function openClient(node, index, delayUrl) {
    try {
      const reply = await fetch(node.url + "/guest-session", { method: "POST", signal: AbortSignal.timeout(ACK_TIMEOUT) })
      if (reply.status !== 201) return recordError("session", reply.status)
      const { token } = await reply.json()
      sessionCount++
      const socket = io(delayUrl ?? node.url, { auth: { token }, autoConnect: false, reconnection: false, transports: ["websocket"] })
      allSockets.push(socket)
      socket.on("playback-state", state => receive(`playback:${state.currentTime}`, index))
      socket.on("chat-message", message => receive(message.content, index))
      connections.push(await connectSocket(socket))
      return { index, socket, username: `Guest ${index}` }
    } catch (error) {
      recordError("connect", error.data?.code ?? "TRANSPORT_OR_SESSION_ERROR")
    }
  }

  async function action(kind, room, client) {
    const id = ++actionId
    const key = `${kind}:${id}`
    const lobby = { roomId: room.id }
    const expected = new Set(room.guests.filter(guest => guest.socket.connected).map(guest => guest.index))
    const entry = { kind, start: performance.now(), expected, received: new Map() }
    actions.set(key, entry)
    const result = kind === "playback"
      ? await send(kind, client, "seek", { ...lobby, seconds: id })
      : await send(kind, client, "send-chat-message", { ...lobby, clientMessageId: `load-${id}`, content: key })
    if (result) entry.ack = result.ms
  }

  try {
    const nodes = await Promise.all(Array.from({ length: options.redisUrl ? 2 : 1 }, () => boot(options, children)))
    if (options.redisUrl) {
      redis = new Redis(options.redisUrl, { connectTimeout: 1500, commandTimeout: 3000, retryStrategy: () => null })
      redis.on("error", () => {})
    }
    if (options.faults) proxy = await delayedProxy(nodes[1 % nodes.length].url)
    const groups = Array.from({ length: Math.ceil(options.clients / ROOM_SIZE) }, (_, group) =>
      Array.from({ length: Math.min(ROOM_SIZE, options.clients - group * ROOM_SIZE) }, (_, member) => group * ROOM_SIZE + member))
    const rooms = (await Promise.all(groups.map(async group => {
      const guests = []
      let id
      // Join each room in order while rooms warm up concurrently.
      for (const index of group) {
        const client = await openClient(nodes[index % nodes.length], index, index === 1 ? proxy?.url : undefined)
        if (!client) continue
        const result = id ? await send("join", client, "join-room", { roomId: id, username: client.username })
          : await send("create", client, "create-room", { username: client.username })
        if (!result) continue
        id = result.response.room.id
        joins.push(result.ms)
        guests.push(client)
      }
      return id && { id, guests }
    }))).filter(Boolean)
    if (!rooms.length) throw new Error("No benchmark rooms were created.")

    const beforeRedis = await redisStats(redis)
    await Promise.all(nodes.map(node => askNode(node, "measure", "measuring")))
    const start = performance.now()
    const interrupted = rooms.flatMap(room => room.guests.map(guest => ({ guest, room }))).find(entry => entry.guest.index === 1)
    const fault = (async () => {
      if (!options.faults || !interrupted) return
      const { guest, room } = interrupted
      await wait(1600)
      guest.socket.io.engine.close()
      await wait(1500)
      const since = performance.now()
      try {
        await connectSocket(guest.socket)
        const resumed = await send("resume", guest, "resume-room", { roomId: room.id })
        recovered = resumed && { recoveryMs: performance.now() - since, playbackVersion: resumed.response.room.playback.version }
      } catch {
        recordError("resume", "TRANSPORT_ERROR")
      }
    })()

    await Promise.all(rooms.map(async (room, index) => {
      for (let tick = 0; tick < options.seconds; tick++) {
        const due = start + index * 30 + tick * 1000
        await wait(Math.max(0, due - performance.now()))
        const chatter = room.guests[(tick + 2) % room.guests.length]
        const tasks = [action("playback", room, room.guests[0])]
        if (tick % 3 === 0 && chatter.socket.connected) tasks.push(action("chat", room, chatter))
        await Promise.all(tasks)
      }
    }))
    await fault
    await wait(Math.max(0, start + options.seconds * 1000 - performance.now()))
    // Count the configured traffic window separately from the delivery drain.
    const actualSeconds = (performance.now() - start) / 1000
    await wait(400)
    const nodeStats = await Promise.all(nodes.map(node => askNode(node, "sample", "metrics")))
    const afterRedis = await redisStats(redis)
    const latency = Object.fromEntries(["playback", "chat"].map(kind => {
      const accepted = [...actions.values()].filter(entry => entry.kind === kind && entry.ack !== undefined)
      const delivery = accepted.flatMap(entry => [...entry.received.values()])
      const expected = accepted.reduce((total, entry) => total + entry.expected.size, 0)
      return [kind, { accepted: accepted.length, perSecond: accepted.length / actualSeconds,
        expectedDeliveries: expected, received: delivery.length, ackMs: quantiles(accepted.map(entry => entry.ack)),
        deliveryMs: quantiles(delivery), delayedClientMs: options.faults
          ? quantiles(accepted.map(entry => entry.received.get(1)).filter(value => value !== undefined)) : null }]
    }))
    const report = {
      platform: `${os.platform()} ${os.release()}`, cpu: os.cpus()[0]?.model, parallelism: os.availableParallelism(),
      memoryGiB: os.totalmem() / 1024 ** 3, node: process.version,
      mode: options.mode, backendInstances: nodes.length, rooms: rooms.length, durationSeconds: actualSeconds,
      faults: options.faults ? { oneWayDelayMs: FAULT_DELAY, offlineMs: 1500, recovered: recovered ?? false } : false,
      clients: { planned: options.clients, issued: sessionCount, connected: connections.length, joined: joins.length,
        successRate: connections.length / options.clients, handshakeMs: quantiles(connections), joinAckMs: quantiles(joins) },
      traffic: latency, errors, backend: nodeStats.map(({ type: _, ...metrics }) => metrics),
      redis: afterRedis && { ...afterRedis, cpuSeconds: afterRedis.cpuSeconds - beforeRedis.cpuSeconds }
    }
    console.log(JSON.stringify(report, null, 2))
    if (Object.keys(errors).length || joins.length !== options.clients || (options.faults && !recovered) ||
      Object.values(latency).some(stats => stats.received !== stats.expectedDeliveries)) process.exitCode = 1
  } finally {
    allSockets.forEach(socket => socket.disconnect())
    proxy?.close()
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const stop = once(child, "exit")
      if (child.connected) child.send({ type: "stop" })
      const expires = new AbortController()
      await Promise.race([stop, wait(4000, null, { signal: expires.signal }).then(() => child.kill())])
      expires.abort()
    }))
    if (redis) {
      try { await removeRunKeys(redis, options.prefix) } finally { redis.disconnect() }
    }
  }
}

Promise.resolve().then(() => run(settings())).catch(error => {
  console.error("Local benchmark failed:", error instanceof TypeError ? "Verify benchmark options and local endpoints." : error.message)
  process.exitCode = 1
})
