const { isIP } = require("node:net")

const DEFAULT_FRONTEND_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173"
const DEFAULT_RECONNECT_GRACE_MS = 30_000
const DEFAULT_ROOM_INACTIVITY_MS = 300_000
const DEFAULT_QUEUE_CAPACITY = 20
const MAX_TIMER_MS = 2_147_483_647
const DEFAULT_LIMITS = {
  maxRooms: 500,
  roomCapacity: 10,
  messageHistory: 100,
  maxGuestSessions: 10_000,
  socketPayloadBytes: 16_384
}
const DEFAULT_RATES = {
  connection: 60,
  session: 20,
  create: 6,
  createIp: 30,
  join: 20,
  joinIp: 80,
  playback: 120,
  chat: 5,
  queue: 30,
  queueRead: 240,
  event: 400
}
const DEFAULT_GUEST_SESSION_TTL_MS = 12 * 60 * 60 * 1000

function integerSetting(env, name, fallback, min, max) {
  const value = Number(env[name]?.trim() || fallback)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(name + " must be an integer between " + min + " and " + max)
  }
  return value
}

function timerSetting(value, fallback, name) {
  const milliseconds = Number(value?.trim() || fallback)
  if (!Number.isInteger(milliseconds) || milliseconds < 0 || milliseconds > MAX_TIMER_MS) {
    throw new Error(name + " must be an integer in milliseconds between 0 and " + MAX_TIMER_MS)
  }
  return milliseconds
}

function loadConfig(env = process.env) {
  const port = Number(env.PORT?.trim() || "3000")
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("PORT must be an integer between 0 and 65535")
  }

  const allowedFrontendOrigins = (env.ALLOWED_FRONTEND_ORIGINS ?? DEFAULT_FRONTEND_ORIGINS)
    .split(",")
    .map(origin => origin.trim())
    .filter(Boolean)

  if (allowedFrontendOrigins.length === 0 || !allowedFrontendOrigins.every(origin =>
    /^https?:\/\//.test(origin) && URL.canParse(origin) && new URL(origin).origin === origin
  )) {
    throw new Error("ALLOWED_FRONTEND_ORIGINS must list HTTP or HTTPS origins without paths or trailing slashes")
  }

  const disconnectGraceMs = timerSetting(env.RECONNECT_GRACE_MS, DEFAULT_RECONNECT_GRACE_MS, "RECONNECT_GRACE_MS")
  const roomInactivityMs = timerSetting(env.ROOM_INACTIVITY_MS, DEFAULT_ROOM_INACTIVITY_MS, "ROOM_INACTIVITY_MS")
  const queueCapacity = integerSetting(env, "QUEUE_CAPACITY", DEFAULT_QUEUE_CAPACITY, 1, 100)
  const guestSessionTtlMs = integerSetting(env, "GUEST_SESSION_TTL_MS", DEFAULT_GUEST_SESSION_TTL_MS, 1000, 7 * 24 * 60 * 60 * 1000)
  const logIntervalMs = integerSetting(env, "LOG_INTERVAL_MS", 60_000, 0, 3_600_000)
  const limits = {
    maxRooms: integerSetting(env, "MAX_ROOMS", DEFAULT_LIMITS.maxRooms, 1, 10_000),
    roomCapacity: integerSetting(env, "ROOM_CAPACITY", DEFAULT_LIMITS.roomCapacity, 1, 50),
    messageHistory: integerSetting(env, "CHAT_HISTORY_LIMIT", DEFAULT_LIMITS.messageHistory, 1, 200),
    maxGuestSessions: integerSetting(env, "MAX_GUEST_SESSIONS", DEFAULT_LIMITS.maxGuestSessions, 1, 50_000),
    socketPayloadBytes: integerSetting(env, "SOCKET_MAX_PAYLOAD_BYTES", DEFAULT_LIMITS.socketPayloadBytes, 1024, 262_144)
  }
  const rates = {
    connection: integerSetting(env, "RATE_CONNECTION_PER_MINUTE", DEFAULT_RATES.connection, 1, 10_000),
    session: integerSetting(env, "RATE_SESSION_PER_MINUTE", DEFAULT_RATES.session, 1, 10_000),
    create: integerSetting(env, "RATE_CREATE_PER_MINUTE", DEFAULT_RATES.create, 1, 10_000),
    createIp: integerSetting(env, "RATE_CREATE_IP_PER_MINUTE", DEFAULT_RATES.createIp, 1, 10_000),
    join: integerSetting(env, "RATE_JOIN_PER_MINUTE", DEFAULT_RATES.join, 1, 10_000),
    joinIp: integerSetting(env, "RATE_JOIN_IP_PER_MINUTE", DEFAULT_RATES.joinIp, 1, 10_000),
    playback: integerSetting(env, "RATE_PLAYBACK_PER_MINUTE", DEFAULT_RATES.playback, 1, 10_000),
    chat: integerSetting(env, "RATE_CHAT_PER_TEN_SECONDS", DEFAULT_RATES.chat, 1, 100),
    queue: integerSetting(env, "RATE_QUEUE_PER_MINUTE", DEFAULT_RATES.queue, 1, 10_000),
    queueRead: integerSetting(env, "RATE_QUEUE_READ_PER_MINUTE", DEFAULT_RATES.queueRead, 1, 10_000),
    event: integerSetting(env, "RATE_SOCKET_EVENTS_PER_MINUTE", DEFAULT_RATES.event, 1, 10_000)
  }
  const trustedProxyIps = (env.TRUSTED_PROXY_IPS ?? "").split(",").map(ip => ip.trim()).filter(Boolean)
  if (trustedProxyIps.some(ip => !isIP(ip) || ip.includes("%"))) throw new Error("TRUSTED_PROXY_IPS must list exact proxy IP addresses")
  const storageMode = env.STORAGE_MODE?.trim() || "memory"
  const redisUrl = env.REDIS_URL?.trim()
  const redisPrefix = env.REDIS_PREFIX?.trim() || "watch-party"
  if (!["memory", "redis"].includes(storageMode)) throw new Error("STORAGE_MODE must be memory or redis")
  if (storageMode === "redis" && (!redisUrl || !URL.canParse(redisUrl) || !["redis:", "rediss:"].includes(new URL(redisUrl).protocol))) {
    throw new Error("REDIS_URL must be a redis or rediss URL in Redis mode")
  }
  if (!/^[a-zA-Z0-9_-]{1,50}$/.test(redisPrefix)) throw new Error("REDIS_PREFIX must contain 1 to 50 letters, digits, underscores or hyphens")
  return {
    port, allowedFrontendOrigins, disconnectGraceMs, roomInactivityMs, queueCapacity, guestSessionTtlMs,
    limits, rates, trustedProxyIps, storageMode, redisUrl, redisPrefix, logIntervalMs, hsts: env.NODE_ENV === "production"
  }
}

module.exports = {
  loadConfig, DEFAULT_RECONNECT_GRACE_MS, DEFAULT_ROOM_INACTIVITY_MS, DEFAULT_QUEUE_CAPACITY,
  DEFAULT_GUEST_SESSION_TTL_MS, DEFAULT_LIMITS, DEFAULT_RATES
}
