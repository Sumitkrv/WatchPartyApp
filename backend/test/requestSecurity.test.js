const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const { test } = require("node:test")
const { createRateLimiter } = require("../rateLimit")
const { createRequestPolicy } = require("../requestPolicy")
const { validateSocketPayload, readGuestToken } = require("../requestValidation")
const { registerSocketHandlers } = require("../socketHandler")

test("schema projection discards client identity fields and rejects inherited or reserved keys", () => {
  const safe = validateSocketPayload("join-room", { roomId: " abc123 ", username: "Guest", role: "host", updatedAt: 123 })
  assert.deepEqual(safe, { ok: true, payload: { roomId: "ABC123", username: "Guest" } })
  assert.equal(validateSocketPayload("play", Object.create({ roomId: "ABC123" })).error.code, "INVALID_PAYLOAD")
  assert.equal(validateSocketPayload("play", { roomId: "ABC123", constructor: "reserved" }).error.code, "INVALID_PAYLOAD")
  assert.equal(validateSocketPayload("seek", { roomId: "ABC123", seconds: NaN }).error.code, "INVALID_POSITION")
  assert.equal(validateSocketPayload("skip-video", {
    roomId: "ABC123", videoId: "dQw4w9WgXcQ", version: 0, queueVersion: Number.MAX_SAFE_INTEGER + 1
  }).error.code, "INVALID_VERSION")
  assert.equal(readGuestToken({ token: [], userId: "ignored" }), null)
})

test("bounded fixed windows expire and protect an accrued quota when at key capacity", () => {
  let time = 0
  const spend = createRateLimiter(1, { windowMs: 1000, maxKeys: 1, now: () => time })
  assert.equal(spend("first"), 0)
  time = 500
  assert.equal(spend("first"), 500)
  assert.equal(spend("second"), 500)
  time = 1000
  assert.equal(spend("second"), 0)
  assert.equal(spend("second"), 1000)
})

test("the rightmost forwarded address is only accepted from a configured immediate proxy", () => {
  const options = { allowedFrontendOrigins: ["https://watch.example"] }
  const request = { socket: { remoteAddress: "::ffff:127.0.0.1" }, headers: { "x-forwarded-for": "192.0.2.10, 192.0.2.20" } }
  assert.equal(createRequestPolicy(options).clientAddress(request), "127.0.0.1")
  const reverseProxy = createRequestPolicy({ ...options, trustedProxyIps: ["127.0.0.1"] })
  assert.equal(reverseProxy.clientAddress(request), "192.0.2.20")
  assert.equal(reverseProxy.originAllowed("null"), false)
  assert.equal(reverseProxy.originAllowed("https://watch.example"), true)
})

test("unexpected socket handler failures return and log safe diagnostics", async t => {
  const log = t.mock.method(console, "error", () => {})
  const socket = new EventEmitter()
  socket.data = { guest: { userId: "guest", expiresAt: 1000 } }
  socket.rooms = new Set(["watch-party:ABC123"])
  const rooms = {
    getMember: () => ({ id: "guest", role: "participant" }),
    getPlayback: () => { throw new Error("private test detail") }
  }
  registerSocketHandlers(null, socket, rooms, { sessionIsActive: () => true })
  const failure = await new Promise(resolve => socket.emit("get-playback-state", { roomId: "ABC123" }, resolve))
  assert.deepEqual(failure, { ok: false, error: { code: "INTERNAL_ERROR", message: "The server could not complete the request. Try again." } })
  assert.equal(log.mock.callCount(), 1)
  const { timestamp, ...entry } = JSON.parse(log.mock.calls[0].arguments[0])
  assert.ok(Number.isFinite(Date.parse(timestamp)))
  assert.deepEqual(entry, { level: "error", event: "request_failed", operation: "get-playback-state", code: "INTERNAL_ERROR" })
})

test("exhausted storage retries return a bounded, safe application error", async () => {
  const socket = new EventEmitter()
  socket.data = { guest: { userId: "guest", expiresAt: 1000 } }
  const storage = { run: async () => { throw Object.assign(new Error("diagnostic detail"), { storageBusy: true }) } }
  registerSocketHandlers(null, socket, null, { storage })
  const result = await new Promise(resolve => socket.emit("get-playback-state", { roomId: "ABC123" }, resolve))
  assert.deepEqual(result, { ok: false, error: { code: "STORAGE_BUSY", message: "The room is busy. Please try again." } })
})

test("queue title revalidation propagates a lost lease after the lookup", async t => {
  const socket = new EventEmitter()
  socket.data = { guest: { userId: "guest", expiresAt: 1000 } }
  socket.rooms = new Set(["watch-party:ABC123"])
  socket.conn = { close: t.mock.fn() }
  const rooms = {
    getMember: () => ({ id: "guest", role: "participant" }),
    getQueueItem: () => ({ videoId: "dQw4w9WgXcQ" })
  }
  const failure = { ok: false, error: { code: "LEASE_LOST", message: "Reconnect to the room." } }
  const storage = { run: t.mock.fn((_socket, _event, _payload, work) => work({ rooms })) }
  storage.run.mock.mockImplementationOnce(async () => ({ response: failure }), 1)
  registerSocketHandlers(null, socket, null, { storage, lookupTitle: async () => "A title" })
  const result = await new Promise(resolve => socket.emit("get-queue-video-title", {
    roomId: "ABC123", itemId: "11111111-1111-4111-8111-111111111111"
  }, resolve))
  assert.deepEqual(result, failure)
  assert.equal(storage.run.mock.callCount(), 2)
  assert.equal(socket.conn.close.mock.callCount(), 1)
})
