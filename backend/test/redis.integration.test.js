const assert = require("node:assert/strict")
const { once } = require("node:events")
const { spawn } = require("node:child_process")
const { createInterface } = require("node:readline")
const { createServer: createTcpServer, connect: connectTcp } = require("node:net")
const { randomUUID } = require("node:crypto")
const { setTimeout: delay } = require("node:timers/promises")
const { test } = require("node:test")
const Redis = require("ioredis")
const { io: socketClient } = require("socket.io-client")
const { createServer } = require("../server")

const redisUrl = process.env.REDIS_TEST_URL
const VIDEO = "M7lc1UVf-VE"

async function fixture(t, settings = {}) {
  const redisPrefix = "wp-test-" + randomUUID()
  const connections = []
  const nodes = []
  t.after(async () => {
    connections.forEach(client => client.disconnect())
    await Promise.allSettled(nodes.map(node => node.close()))
    const db = new Redis(redisUrl, { lazyConnect: true, connectTimeout: 1000, maxRetriesPerRequest: 0 })
    db.on("error", () => {})
    try {
      await db.connect()
      let cursor = "0"
      do {
        const [next, keys] = await db.scan(cursor, "MATCH", redisPrefix + ":v1:*", "COUNT", 100)
        if (keys.length) await db.unlink(...keys)
        cursor = next
      } while (cursor !== "0")
    } finally {
      db.disconnect()
    }
  })

  async function node(overrides) {
    const app = createServer({
      allowedFrontendOrigins: ["http://localhost:5173"],
      storageMode: "redis", redisUrl, redisPrefix, disconnectGraceMs: 3500, roomInactivityMs: 700,
      ...settings, ...overrides
    })
    nodes.push(app)
    await app.start()
    app.httpServer.listen(0, "127.0.0.1")
    await once(app.httpServer, "listening")
    app.url = "http://127.0.0.1:" + app.httpServer.address().port
    return app
  }

  async function issue(server) {
    const result = await fetch(server.url + "/guest-session", { method: "POST" })
    assert.equal(result.status, 201)
    return result.json()
  }

  async function connect(server, session) {
    const client = socketClient(server.url, {
      autoConnect: false, transports: ["websocket"], reconnection: false, auth: { token: session.token }
    })
    connections.push(client)
    const ready = new Promise((resolve, reject) => {
      client.once("connect", resolve)
      client.once("connect_error", reject)
    })
    client.connect()
    await ready
    return client
  }

  return { node, issue, connect, redisPrefix }
}

function request(client, event, payload = {}) {
  return client.timeout(4000).emitWithAck(event, payload)
}

async function waitFor(check, ms = 5000) {
  const end = Date.now() + ms
  do {
    const value = await check()
    if (value) return value
    await delay(100)
  } while (Date.now() < end)
  throw new Error("Timed out waiting for shared Redis state")
}

test("independent Redis-backed nodes share authorization, room history and atomic playback", { skip: !redisUrl }, async t => {
  const { node, issue, connect } = await fixture(t)
  const first = await node()
  const second = await node()
  assert.equal((await fetch(first.url + "/ready")).status, 200)

  // Credentials deliberately cross the HTTP issuer and the socket server.
  const hostSession = await issue(second)
  const memberSession = await issue(first)
  const host = await connect(first, hostSession)
  const member = await connect(second, memberSession)
  const [created, other] = await Promise.all([
    request(host, "create-room", { username: "Host" }),
    request(member, "create-room", { username: "Member" })
  ])
  assert.equal(created.ok, true, JSON.stringify(created))
  assert.equal(other.ok, true, JSON.stringify(other))
  assert.notEqual(created.room.id, other.room.id)
  const roomId = created.room.id
  const joined = await request(member, "join-room", { roomId, username: "Member" })
  assert.equal(joined.room.participants.length, 2)
  assert.equal((await first.diagnostics()).activeRooms, 1)
  assert.equal((await second.diagnostics()).activeRooms, 1)
  assert.equal((await request(member, "join-room", { roomId: other.room.id, username: "Member" })).error.code, "ROOM_NOT_FOUND")
  assert.equal((await request(member, "seek", { roomId, seconds: 12 })).error.code, "FORBIDDEN")

  let latestRoster
  member.on("participants", users => { latestRoster = users })
  assert.equal((await request(host, "set-moderator", { roomId, targetId: memberSession.userId, enabled: true })).ok, true)
  await waitFor(() => latestRoster?.some(user => user.id === memberSession.userId && user.role === "moderator"))
  const remoteQueue = once(host, "queue-state", { signal: AbortSignal.timeout(4000) })
  const added = await request(member, "add-queue-video", { roomId, videoId: VIDEO })
  assert.equal((await remoteQueue)[0].items[0].videoId, VIDEO)
  assert.equal(added.ok, true)
  const remoteChat = once(host, "chat-message", { signal: AbortSignal.timeout(4000) })
  const sent = await request(member, "send-chat-message", { roomId, clientMessageId: "shared-1", content: "Shared history" })
  assert.equal((await remoteChat)[0].id, sent.message.id)

  const actions = await Promise.all([
    request(host, "seek", { roomId, seconds: 12 }),
    request(member, "seek", { roomId, seconds: 18 })
  ])
  assert.deepEqual(actions.map(action => action.state.version).sort(), [1, 2])
  const playback = await request(member, "get-playback-state", { roomId })
  const next = await Promise.all([
    request(host, "skip-video", { roomId, videoId: playback.state.videoId, version: 2, queueVersion: added.queue.version }),
    request(member, "seek", { roomId, seconds: 21 })
  ])
  if (!next[0].ok) {
    assert.equal(next[0].error.code, "STALE_PLAYBACK")
    const current = await request(host, "get-playback-state", { roomId })
    assert.equal((await request(host, "skip-video", {
      roomId, videoId: current.state.videoId, version: current.state.version, queueVersion: added.queue.version
    })).ok, true)
  }
  const snapshot = await request(member, "get-room-state", { roomId })
  assert.equal(snapshot.room.playback.videoId, VIDEO)
  assert.deepEqual(snapshot.room.queue.items, [])
  assert.ok(snapshot.messages.some(message => message.id === sent.message.id))

  await first.close()
  await waitFor(() => latestRoster?.some(user => user.id === hostSession.userId && user.connectionStatus === "reconnecting"))
  const restarted = await node()
  const resumedHost = await connect(restarted, hostSession)
  const resumed = await request(resumedHost, "resume-room", { roomId })
  assert.equal(resumed.room.hostId, hostSession.userId)
  assert.deepEqual(resumed.room.playback, snapshot.room.playback)
  assert.equal((await request(resumedHost, "get-chat-history", { roomId })).messages.at(-1).id, sent.message.id)
})

test("Redis deadlines promote a host on another node and clean up only abandoned rooms", { skip: !redisUrl }, async t => {
  const { node, issue, connect } = await fixture(t, { disconnectGraceMs: 900 })
  const first = await node()
  const second = await node()
  const host = await connect(first, await issue(first))
  const guestSession = await issue(second)
  const guest = await connect(second, guestSession)
  const roomId = (await request(host, "create-room", { username: "Host" })).room.id
  await request(guest, "join-room", { roomId, username: "Guest" })
  await first.close()
  await waitFor(async () => (await request(guest, "get-room-state", { roomId })).room.hostId === guestSession.userId)
  await delay(900)
  assert.equal((await request(guest, "get-room-state", { roomId })).ok, true)

  guest.disconnect()
  await delay(1800)
  const joiner = await connect(second, await issue(second))
  assert.equal((await request(joiner, "join-room", { roomId, username: "Other" })).error.code, "ROOM_NOT_FOUND")
})

test("a surviving backend recovers room ownership after another process crashes", { skip: !redisUrl, timeout: 30_000 }, async t => {
  const { node, issue, connect, redisPrefix } = await fixture(t, { disconnectGraceMs: 500 })
  const surviving = await node()
  const child = spawn(process.execPath, [require.resolve("../server")], {
    env: {
      ...process.env, STORAGE_MODE: "redis", REDIS_URL: redisUrl, REDIS_PREFIX: redisPrefix,
      PORT: "0", RECONNECT_GRACE_MS: "500"
    },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true
  })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL") })
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Independent backend did not start")), 5000)
    child.once("error", reject)
    child.once("exit", () => { clearTimeout(timeout); reject(new Error("Independent backend stopped before starting")) })
    const lines = createInterface({ input: child.stdout })
    lines.on("line", line => {
      const entry = JSON.parse(line)
      if (entry.event === "server_started") {
        clearTimeout(timeout)
        lines.close()
        resolve(entry.port)
      }
    })
  })
  const host = await connect({ url: "http://127.0.0.1:" + port }, await issue(surviving))
  const viewerSession = await issue(surviving)
  const viewer = await connect(surviving, viewerSession)
  const { room } = await request(host, "create-room", { username: "Host" })
  await request(viewer, "join-room", { roomId: room.id, username: "Viewer" })
  const exited = once(child, "exit")
  child.kill("SIGKILL")
  await exited
  await waitFor(async () => {
    const snapshot = await request(viewer, "get-room-state", { roomId: room.id })
    return snapshot.room?.hostId === viewerSession.userId
  }, 21_000)
  assert.equal((await request(viewer, "play", { roomId: room.id })).ok, true)
})

test("Redis connectivity loss fails readiness and returns a controlled socket error", { skip: !redisUrl }, async t => {
  const remote = new URL(redisUrl)
  const upstreamAddress = { host: remote.hostname, port: Number(remote.port || 6379) }
  // A loopback TCP relay allows this test to isolate its own backend without
  // shutting down the shared development Redis endpoint.
  const connections = new Set()
  const relay = createTcpServer(client => {
    const upstream = connectTcp(upstreamAddress)
    connections.add(client)
    connections.add(upstream)
    for (const [socket, peer] of [[client, upstream], [upstream, client]]) {
      socket.on("error", () => peer.destroy())
      socket.on("close", () => { connections.delete(socket); peer.destroy() })
    }
    client.pipe(upstream).pipe(client)
  })
  relay.listen(0, "127.0.0.1")
  await once(relay, "listening")
  t.after(() => {
    relay.close()
    for (const socket of connections) socket.destroy()
  })
  remote.hostname = "127.0.0.1"
  remote.port = String(relay.address().port)
  const { node, issue, connect } = await fixture(t)
  const server = await node({ redisUrl: remote.href })
  const client = await connect(server, await issue(server))
  const { room } = await request(client, "create-room", { username: "Host" })
  relay.close()
  for (const socket of connections) socket.destroy()
  await waitFor(async () => (await fetch(server.url + "/ready")).status === 503)
  assert.equal((await fetch(server.url + "/health")).status, 200)
  assert.equal((await request(client, "play", { roomId: room.id })).error.code, "STORAGE_UNAVAILABLE")
})

test("the Redis session rate limit applies across HTTP issuers", { skip: !redisUrl }, async t => {
  const { node, issue } = await fixture(t, { rates: { session: 1 } })
  const first = await node()
  const second = await node()
  await issue(first)
  const reply = await fetch(second.url + "/guest-session", { method: "POST" })
  assert.equal(reply.status, 429)
  assert.equal((await reply.json()).error.code, "RATE_LIMITED")
})

test("a chat retry on a different instance returns the same message and produces one delivery", { skip: !redisUrl }, async t => {
  const { node, issue, connect } = await fixture(t)
  const first = await node()
  const second = await node()
  const senderSession = await issue(first)
  const sender = await connect(first, senderSession)
  const viewer = await connect(second, await issue(second))
  const { room } = await request(sender, "create-room", { username: "Sender" })
  await request(viewer, "join-room", { roomId: room.id, username: "Viewer" })

  const payload = { roomId: room.id, clientMessageId: "retry-across-nodes", content: "Only send this once" }
  const delivery = once(viewer, "chat-message", { signal: AbortSignal.timeout(4000) })
  const original = await request(sender, "send-chat-message", payload)
  assert.equal((await delivery)[0].id, original.message.id)
  const replacement = await connect(second, senderSession)
  assert.equal((await request(replacement, "resume-room", { roomId: room.id })).ok, true)

  let repeated = 0
  viewer.on("chat-message", () => { repeated++ })
  const retry = await request(replacement, "send-chat-message", payload)
  assert.equal(retry.duplicate, true)
  assert.equal(retry.message.id, original.message.id)
  // This marker traverses the same delivery path after the retry.
  const marker = once(viewer, "chat-message", { signal: AbortSignal.timeout(4000) })
  assert.equal((await request(replacement, "send-chat-message", {
    ...payload, clientMessageId: "marker-after-retry", content: "Delivery marker"
  })).ok, true)
  assert.equal((await marker)[0].content, "Delivery marker")
  assert.equal(repeated, 1)
  const history = await request(viewer, "get-chat-history", { roomId: room.id })
  assert.equal(history.messages.filter(message => message.id === original.message.id).length, 1)
})

test("parallel room setup across both instances preserves membership for every guest", { skip: !redisUrl }, async t => {
  const { node, issue, connect } = await fixture(t, { rates: { session: 40 } })
  const first = await node()
  const second = await node()
  const rooms = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
    const [hostSession, viewerSession] = await Promise.all([issue(first), issue(second)])
    const [host, viewer] = await Promise.all([connect(first, hostSession), connect(second, viewerSession)])
    const created = await request(host, "create-room", { username: `Host ${index}` })
    assert.equal(created.ok, true, JSON.stringify(created))
    const joined = await request(viewer, "join-room", { roomId: created.room.id, username: `Viewer ${index}` })
    assert.equal(joined.ok, true, JSON.stringify(joined))
    const snapshot = await request(host, "get-room-state", { roomId: created.room.id })
    assert.deepEqual(snapshot.room.participants.map(member => member.id), [hostSession.userId, viewerSession.userId])
    return created.room.id
  }))
  assert.equal(new Set(rooms).size, rooms.length)
})
