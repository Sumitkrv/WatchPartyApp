const { createServer: createHttpServer } = require("node:http")
const { createApp } = require("./app")
const { loadConfig, DEFAULT_LIMITS, DEFAULT_RATES, DEFAULT_GUEST_SESSION_TTL_MS, DEFAULT_RECONNECT_GRACE_MS,
  DEFAULT_QUEUE_CAPACITY, DEFAULT_ROOM_INACTIVITY_MS } = require("./config")
const { createSocketServer } = require("./socketServer")
const { createRequestPolicy } = require("./requestPolicy")
const { createMemoryStorage } = require("./memoryStorage")
const { log } = require("./logger")

const PLAYBACK_ACTIONS = new Set(["play", "pause", "seek", "change-video", "set-playback-rate", "skip-video", "video-ended"])
const SHUTDOWN_TIMEOUT_MS = 25_000

function createServer(config = loadConfig()) {
  const { allowedFrontendOrigins } = config
  const limits = { ...DEFAULT_LIMITS, ...config.limits }
  const rates = { ...DEFAULT_RATES, ...config.rates }
  const options = {
    disconnectGraceMs: DEFAULT_RECONNECT_GRACE_MS, roomInactivityMs: DEFAULT_ROOM_INACTIVITY_MS,
    queueCapacity: DEFAULT_QUEUE_CAPACITY, guestSessionTtlMs: DEFAULT_GUEST_SESSION_TTL_MS, redisPrefix: "watch-party",
    ...config, limits, rates
  }
  const storage = config.storageMode === "redis" ? require("./redisStorage").createRedisStorage(options) : null
  const stores = storage ?? createMemoryStorage(options)
  const policy = createRequestPolicy(config)
  const { rateGuards, sessions, rooms } = stores
  const counters = {
    connectionsAccepted: 0, connectionsRejected: 0, disconnects: 0, socketErrors: 0,
    playbackAccepted: 0, playbackRejected: 0, stalePlaybackRequests: 0, clockProbes: 0
  }
  let draining = false
  let lastReadiness
  const isDraining = () => draining

  async function readiness() {
    if (draining) return false
    const ready = storage ? await storage.readiness() : true
    if (draining) return false
    if (storage && ready !== lastReadiness) {
      log(ready ? "info" : "warn", "storage_readiness", { ready })
      lastReadiness = ready
    }
    return ready
  }

  function recordSocketResult(event, result) {
    if (!result.ok) counters.socketErrors++
    if (PLAYBACK_ACTIONS.has(event)) {
      if (result.ok) counters.playbackAccepted++
      else counters.playbackRejected++
      if (result.error?.code === "STALE_PLAYBACK") counters.stalePlaybackRequests++
    }
    if (event === "playback-clock" && result.ok) counters.clockProbes++
  }

  const app = createApp(allowedFrontendOrigins, sessions, policy, rateGuards, readiness, isDraining)
  const httpServer = createHttpServer(app)
  const { io, disconnectGuests } = createSocketServer(httpServer, sessions, policy, rateGuards, {
    ...options, storage, rooms, counters, recordSocketResult, isDraining
  })

  async function diagnostics() {
    const activeRooms = storage ? await storage.activeRoomCount().catch(() => null) : rooms.activeRoomCount()
    return { storageMode: storage ? "redis" : "memory", connectedSockets: io.sockets.sockets.size,
      activeRooms, uptimeSeconds: Math.floor(process.uptime()), ...counters }
  }

  let closing
  function close() {
    draining = true
    closing ??= (async () => {
      try {
        await disconnectGuests()
        await io.close()
      } finally {
        storage?.close()
      }
    })()
    return closing
  }

  return { httpServer, io, start: async () => storage?.start(io), close, diagnostics }
}

async function main() {
  let server
  try {
    const config = loadConfig()
    server = createServer(config)
    await server.start()
    const { httpServer } = server
    let metricsTimer
    let collectingMetrics = false
    let stopping = false
    async function stop(signal) {
      if (stopping) return
      stopping = true
      clearInterval(metricsTimer)
      log("info", "shutdown_started", { signal })
      const deadline = setTimeout(() => {
        log("error", "shutdown_timeout")
        process.exit(1)
      }, SHUTDOWN_TIMEOUT_MS)
      deadline.unref()
      try {
        await server.close()
        log("info", "shutdown_complete")
      } catch {
        log("error", "shutdown_failed")
        process.exitCode = 1
      } finally {
        clearTimeout(deadline)
      }
    }
    httpServer.once("error", () => {
      log("error", "http_listener_failed", { port: config.port })
      process.exitCode = 1
      void stop("HTTP_LISTENER_ERROR")
    })
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void stop(signal) })
    httpServer.listen(config.port, "0.0.0.0", () => {
      log("info", "server_started", { port: httpServer.address().port, storageMode: config.storageMode })
      if (config.logIntervalMs) {
        metricsTimer = setInterval(async () => {
          if (collectingMetrics || stopping) return
          collectingMetrics = true
          try {
            const fields = await server.diagnostics()
            if (!stopping) log("info", "server_metrics", fields)
          } finally {
            collectingMetrics = false
          }
        }, config.logIntervalMs)
        metricsTimer.unref()
      }
    })
  } catch (error) {
    log("error", "startup_failed", { code: error.storageUnavailable ? "STORAGE_UNAVAILABLE" : "INVALID_CONFIGURATION" })
    process.exitCode = 1
    await server?.close()
  }
}

if (require.main === module) void main()

module.exports = { createServer }
