const assert = require("node:assert/strict")
const { once } = require("node:events")
const { test } = require("node:test")
const { io: createClient } = require("socket.io-client")
const { createServer } = require("..")
const { loadConfig } = require("../config")

const FRONTEND_ORIGIN = "http://localhost:5173"
const FIRST_QUEUED = "M7lc1UVf-VE"
const SECOND_QUEUED = "a_B-cD3EfG4"

async function startServer(t, options = {}) {
  const { httpServer, io, close, diagnostics } = createServer({
    allowedFrontendOrigins: [FRONTEND_ORIGIN], disconnectGraceMs: 0, roomInactivityMs: 0, ...options
  })
  assert.equal(httpServer.listening, false)
  const clients = []
  t.after(async () => {
    clients.forEach(client => client.disconnect())
    await close()
  })

  const listening = once(httpServer, "listening", { signal: AbortSignal.timeout(3000) })
  httpServer.listen(0, "127.0.0.1")
  await listening
  const url = "http://127.0.0.1:" + httpServer.address().port

  function newClient(options = {}) {
    const client = createClient(url, {
      autoConnect: false,
      forceNew: true,
      reconnection: false,
      ...options
    })
    clients.push(client)
    return client
  }

  async function issueGuest() {
    const response = await fetch(url + "/guest-session", { method: "POST", headers: { Origin: FRONTEND_ORIGIN } })
    assert.equal(response.status, 201)
    assert.equal(response.headers.get("cache-control"), "no-store")
    return response.json()
  }

  async function connect(guest) {
    const session = guest ?? await issueGuest()
    const client = newClient({ extraHeaders: { Origin: FRONTEND_ORIGIN }, auth: { token: session.token } })
    const ready = receive(client, "connect")
    client.connect()
    await ready
    client.guestId = session.userId
    return client
  }

  return { url, io, newClient, connect, issueGuest, diagnostics }
}

async function receive(emitter, event) {
  const [payload] = await once(emitter, event, { signal: AbortSignal.timeout(3000) })
  return payload
}

function fakeTimers() {
  const jobs = new Map()
  let now = 0
  return {
    setTimeout(callback, delay) {
      const handle = {}
      jobs.set(handle, { callback, at: now + delay })
      return handle
    },
    clearTimeout(handle) {
      jobs.delete(handle)
    },
    nextCallback() {
      return jobs.values().next().value?.callback
    },
    advance(milliseconds) {
      const end = now + milliseconds
      for (;;) {
        const next = [...jobs].sort((first, second) => first[1].at - second[1].at)[0]
        if (!next || next[1].at > end) break
        const [handle, { at, callback }] = next
        jobs.delete(handle)
        now = at
        callback()
      }
      now = end
    }
  }
}

function request(client, event, payload) {
  return client.timeout(3000).emitWithAck(event, payload)
}

async function create(client, username, roomName) {
  const result = await request(client, "create-room", { username, roomName })
  assert.equal(result.ok, true, result.error?.message)
  assert.equal(result.userId, client.guestId)
  return result.room
}

test("reports aggregate room, connection, and playback diagnostics", async t => {
  const { connect, diagnostics } = await startServer(t)
  assert.equal((await diagnostics()).activeRooms, 0)
  const host = await connect()
  const viewer = await connect()
  const { id: roomId } = await create(host, "Host")
  assert.equal((await request(viewer, "join-room", { roomId, username: "Viewer" })).ok, true)
  assert.equal((await request(host, "playback-clock", {})).ok, true)
  assert.equal((await request(host, "play", { roomId })).ok, true)
  assert.equal((await request(viewer, "pause", { roomId })).error.code, "FORBIDDEN")
  const stats = await diagnostics()
  assert.equal(stats.activeRooms, 1)
  assert.equal(stats.connectedSockets, 2)
  assert.equal(stats.connectionsAccepted, 2)
  assert.equal(stats.clockProbes, 1)
  assert.equal(stats.playbackAccepted, 1)
  assert.equal(stats.playbackRejected, 1)
  assert.equal(stats.socketErrors, 1)
  assert.ok(!JSON.stringify(stats).includes(roomId))
})

test("validates malformed event arguments and keeps rejected updates out of room state", async t => {
  const { connect } = await startServer(t)
  const host = await connect()
  const { id: roomId, playback } = await create(host, "Host")
  const invalid = [
    ["play", [roomId], "INVALID_PAYLOAD"],
    ["seek", { roomId, seconds: -1 }, "INVALID_POSITION"],
    ["seek", { roomId, seconds: Number.MAX_VALUE }, "INVALID_POSITION"],
    ["seek", { roomId, seconds: Infinity }, "INVALID_POSITION"],
    ["set-playback-rate", { roomId, playbackRate: "1" }, "INVALID_PLAYBACK_RATE"],
    ["video-ended", { roomId, videoId: playback.videoId, version: 0, duration: 86401 }, "INVALID_DURATION"],
    ["move-queue-video", { roomId, itemId: FIRST_QUEUED, toIndex: 99, queueVersion: 0 }, "INVALID_QUEUE_ITEM"],
    ["remove-member", { roomId, targetId: {} }, "INVALID_MEMBER_ID"],
    ["create-room", { username: "System" }, "USERNAME_RESERVED"],
    ["create-room", { username: "Host\u202e" }, "INVALID_USERNAME"],
    ["future-event", { roomId }, "UNKNOWN_EVENT"]
  ]
  for (const [event, payload, code] of invalid) {
    assert.equal((await request(host, event, payload)).error.code, code, event)
  }
  assert.equal((await host.timeout(3000).emitWithAck("play", { roomId }, {})).error.code, "INVALID_PAYLOAD")
  assert.deepEqual((await request(host, "get-playback-state", { roomId })).state, playback)
})

test("applies connection and session quotas by client IP without honoring untrusted forwarded headers", async t => {
  const { url, newClient, issueGuest } = await startServer(t, { rates: { connection: 1, session: 1 } })
  const issued = await issueGuest()
  const limited = await fetch(url + "/guest-session", {
    method: "POST", headers: { Origin: FRONTEND_ORIGIN, "X-Forwarded-For": "192.0.2.15" }
  })
  assert.equal(limited.status, 429)
  assert.match(limited.headers.get("retry-after"), /^\d+$/)
  const denied = await limited.json()
  assert.equal(denied.error.code, "RATE_LIMITED")
  assert.ok(denied.error.retryAfterMs > 0)

  const first = newClient({ transports: ["websocket"], auth: { token: issued.token }, extraHeaders: { Origin: FRONTEND_ORIGIN } })
  const firstConnected = receive(first, "connect")
  first.connect()
  await firstConnected
  const second = newClient({
    transports: ["websocket"], auth: { token: issued.token },
    extraHeaders: { Origin: FRONTEND_ORIGIN, "X-Forwarded-For": "192.0.2.16" }
  })
  const refused = receive(second, "connect_error")
  second.connect()
  await refused
  assert.equal(second.connected, false)
  assert.equal(first.connected, true)
})

test("limits unsuccessful room guesses across guest sessions on the same address", async t => {
  const { connect } = await startServer(t, { rates: { join: 1, joinIp: 3 } })
  const [one, two, three] = await Promise.all([connect(), connect(), connect()])
  assert.equal((await request(one, "join-room", { roomId: "000000", username: "One" })).error.code, "ROOM_NOT_FOUND")
  assert.equal((await request(one, "join-room", { roomId: "111111", username: "One" })).error.code, "RATE_LIMITED")
  assert.equal((await request(two, "join-room", { roomId: "111111", username: "Two" })).error.code, "ROOM_NOT_FOUND")
  assert.equal((await request(three, "join-room", { roomId: "000000", username: "Three" })).error.code, "RATE_LIMITED")
})

test("rate limits create, playback, chat, and queue operations without applying denied mutations", async t => {
  const { connect } = await startServer(t, { rates: { create: 1, playback: 2, chat: 1, queue: 1 } })
  const [host, viewer] = await Promise.all([connect(), connect()])
  const { id: roomId } = await create(host, "Host")
  await join(viewer, roomId, "Viewer")
  assert.equal((await request(host, "create-room", { username: "Host", roomName: "Another" })).error.code, "RATE_LIMITED")

  assert.equal((await request(host, "play", { roomId })).ok, true)
  const seek = await request(host, "seek", { roomId, seconds: 15 })
  assert.equal((await request(host, "pause", { roomId })).error.code, "RATE_LIMITED")
  assert.deepEqual((await request(viewer, "get-playback-state", { roomId })).state, seek.state)

  assert.equal((await sendChat(host, roomId, "first", "First")).ok, true)
  assert.equal((await sendChat(host, roomId, "second", "Second")).error.code, "CHAT_RATE_LIMITED")
  assert.equal((await sendChat(host, roomId, "first", "First")).duplicate, true)

  const queued = await request(host, "add-queue-video", { roomId, videoId: FIRST_QUEUED })
  const rejected = await request(host, "remove-queue-video", { roomId, itemId: queued.queue.items[0].id })
  assert.equal(rejected.error.code, "RATE_LIMITED")
  assert.deepEqual((await request(viewer, "resume-room", { roomId })).room.queue, queued.queue)
})

test("enforces configured room, participant, and chat storage capacities", async t => {
  const { connect } = await startServer(t, { limits: { maxRooms: 1, roomCapacity: 2, messageHistory: 2 } })
  const [host, viewer, extra] = await Promise.all([connect(), connect(), connect()])
  const room = await create(host, "Host")
  assert.equal(room.maxCapacity, 2)
  assert.equal(room.chatHistoryLimit, 2)
  await join(viewer, room.id, "Viewer")
  assert.equal((await request(extra, "join-room", { roomId: room.id, username: "Extra" })).error.code, "ROOM_FULL")
  assert.equal((await request(extra, "create-room", { username: "Extra" })).error.code, "SERVER_ROOM_LIMIT")
  assert.equal((await sendChat(viewer, room.id, "one", "One")).ok, true)
  assert.equal((await sendChat(viewer, room.id, "two", "Two")).ok, true)
  const history = await request(host, "get-chat-history", { roomId: room.id })
  assert.deepEqual(history.messages.map(message => message.content), ["One", "Two"])
})

test("guest revocation releases membership and blocks reusing the same credential", async t => {
  const { connect, newClient, issueGuest, io } = await startServer(t, { disconnectGraceMs: 30_000 })
  const credential = await issueGuest()
  const [host, guest] = await Promise.all([connect(), connect(credential)])
  const { id: roomId } = await create(host, "Host")
  await join(guest, roomId, "Guest")
  assert.deepEqual(io.sockets.sockets.get(guest.id).handshake.auth, {})
  const notice = receive(guest, "guest-session-ended")
  const updated = receiveRoster(host, roomId, 1)
  const revoking = request(guest, "revoke-guest-session", { userId: host.guestId })
  const queued = request(guest, "add-queue-video", { roomId, videoId: FIRST_QUEUED }).catch(() => ({ ok: false }))
  assert.deepEqual(await revoking, { ok: true })
  assert.equal((await queued).ok, false)
  assert.equal((await notice).reason, "revoked")
  assert.equal((await updated)[0].id, host.guestId)
  const blocked = newClient({ auth: { token: credential.token } })
  const failed = receive(blocked, "connect_error")
  blocked.connect()
  assert.equal((await failed).data.code, "INVALID_GUEST_SESSION")
  assert.equal((await request(host, "get-playback-state", { roomId })).ok, true)
  assert.deepEqual((await request(host, "resume-room", { roomId })).room.queue.items, [])
})

test("guest issuance refuses requests once the configured session store is full", async t => {
  const { url, issueGuest, connect } = await startServer(t, { limits: { maxGuestSessions: 1 } })
  const credential = await issueGuest()
  const blocked = await fetch(url + "/guest-session", { method: "POST" })
  assert.equal(blocked.status, 503)
  assert.equal((await blocked.json()).error.code, "SESSION_CAPACITY")

  const guest = await connect(credential)
  assert.equal((await request(guest, "revoke-guest-session", {})).ok, true)
  const replacement = await issueGuest()
  assert.notEqual(replacement.userId, credential.userId)
})

test("disconnects a socket that exceeds the configured incoming packet limit", async t => {
  const { connect, newClient, issueGuest } = await startServer(t, { limits: { socketPayloadBytes: 1024 } })
  const credential = await issueGuest()
  const client = newClient({ transports: ["websocket"], auth: { token: credential.token } })
  const ready = receive(client, "connect")
  client.connect()
  await ready
  client.guestId = credential.userId
  const { id: roomId } = await create(client, "Host")
  const disconnected = receive(client, "disconnect")
  client.emit("send-chat-message", { roomId, clientMessageId: "too-big", content: "x".repeat(2048) })
  await disconnected
  assert.equal(client.connected, false)
  assert.equal((await create(await connect(), "Second host")).participants.length, 1)
})

async function join(client, roomId, username) {
  const result = await request(client, "join-room", { roomId, username })
  assert.equal(result.ok, true, result.error?.message)
  return result.room
}

function receiveRoster(client, roomId, size, matches = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off("participants", handleRoster)
      reject(new Error("Timed out waiting for a room roster"))
    }, 3000)

    function handleRoster(users, sourceRoomId) {
      if (sourceRoomId !== roomId || users.length !== size || !matches(users)) return
      clearTimeout(timer)
      client.off("participants", handleRoster)
      resolve(users)
    }

    client.on("participants", handleRoster)
  })
}

function sendChat(client, roomId, clientMessageId, content) {
  return request(client, "send-chat-message", { roomId, clientMessageId, content })
}

function chatHistory(client, roomId) {
  return request(client, "get-chat-history", { roomId })
}

test("chat delivers trusted text and sender metadata only to the corresponding room", async t => {
  const { connect } = await startServer(t)
  const [host, viewer, outsider] = await Promise.all([connect(), connect(), connect()])
  const room = await create(host, "Host")
  const other = await create(outsider, "Other")
  await join(viewer, room.id, "Viewer")
  await Promise.all([chatHistory(host, room.id), chatHistory(outsider, other.id)])
  const receivedOutside = []
  outsider.on("chat-message", message => receivedOutside.push(message))

  const incoming = once(host, "chat-message", { signal: AbortSignal.timeout(3000) })
  const startedAt = Date.now()
  const response = await request(viewer, "send-chat-message", {
    roomId: room.id, clientMessageId: "greeting", content: "  Hello <b>world</b> 😀  ",
    senderId: host.guestId, username: "Forged", role: "host", timestamp: 0
  })
  assert.equal(response.ok, true)
  const [message, sourceRoomId] = await incoming
  assert.equal(sourceRoomId, room.id)
  assert.deepEqual(message, response.message)
  assert.equal(message.senderId, viewer.guestId)
  assert.equal(message.username, "Viewer")
  assert.equal(message.role, "participant")
  assert.equal(message.content, "Hello <b>world</b> 😀")
  assert.ok(message.timestamp >= startedAt && message.timestamp <= Date.now())

  assert.equal((await sendChat(outsider, room.id, "cross-room", "Hi")).error.code, "NOT_IN_ROOM")
  assert.equal((await chatHistory(outsider, room.id)).error.code, "NOT_IN_ROOM")
  assert.equal((await chatHistory(outsider, other.id)).messages.some(entry => entry.id === message.id), false)
  assert.deepEqual(receivedOutside, [])
  assert.deepEqual((await chatHistory(viewer, room.id)).messages.at(-1), message)

  const playback = once(viewer, "playback-state", { signal: AbortSignal.timeout(3000) })
  const seek = await request(host, "seek", { roomId: room.id, seconds: 12 })
  assert.equal(seek.ok, true)
  assert.deepEqual(await playback, [seek.state, room.id])
  assert.equal(seek.state.currentTime, 12)
})

test("room chat restores history on resume and accepts the same guest's retry only once", async t => {
  const { connect, issueGuest } = await startServer(t, { disconnectGraceMs: 30000 })
  const guest = await issueGuest()
  const [host, viewer] = await Promise.all([connect(), connect(guest)])
  const room = await create(host, "Host")
  await join(viewer, room.id, "Viewer")
  const deliveries = []
  host.on("chat-message", message => {
    if (message.type === "message") deliveries.push(message)
  })
  const first = await sendChat(viewer, room.id, "retried", "Keep this once")
  assert.equal(first.ok, true)
  assert.equal(first.duplicate, false)

  const roster = receiveRoster(host, room.id, 2, users => users.some(user => user.connectionStatus === "reconnecting"))
  viewer.disconnect()
  await roster
  const offline = await sendChat(host, room.id, "while-away", "Welcome back")
  assert.equal(offline.ok, true)

  const returning = await connect(guest)
  assert.equal((await chatHistory(returning, room.id)).error.code, "NOT_IN_ROOM")
  assert.equal((await request(returning, "resume-room", { roomId: room.id })).ok, true)
  const retry = await sendChat(returning, room.id, "retried", "Changed retry")
  assert.deepEqual(retry, { ...first, duplicate: true })
  const history = await chatHistory(returning, room.id)
  assert.deepEqual(history.messages.map(message => message.content), [
    "Host joined the room.", "Viewer joined the room.", "Keep this once", "Welcome back"
  ])
  await chatHistory(host, room.id)
  assert.deepEqual(deliveries.map(message => message.id), [first.messageId, offline.messageId])
})

test("chat rejects invalid messages and limits spamming without charging duplicate retries", async t => {
  const { connect } = await startServer(t)
  const [host, viewer] = await Promise.all([connect(), connect()])
  const room = await create(host, "Host")
  await join(viewer, room.id, "Viewer")

  assert.equal((await sendChat(viewer, room.id, "empty", "  ")).error.code, "INVALID_CHAT_MESSAGE")
  assert.equal((await sendChat(viewer, room.id, "large", "a".repeat(501))).error.code, "INVALID_CHAT_MESSAGE")
  assert.equal((await sendChat(viewer, room.id, "invalid id", "Hello")).error.code, "INVALID_CHAT_ID")

  const keys = ["one", "two", "three", "four", "five"]
  for (const key of keys) assert.equal((await sendChat(viewer, room.id, key, "Hello")).ok, true)
  assert.equal((await sendChat(viewer, room.id, "six", "Hello")).error.code, "CHAT_RATE_LIMITED")
  assert.equal((await sendChat(viewer, room.id, "one", "Hello")).duplicate, true)
  assert.equal((await sendChat(host, room.id, "one", "Same request ID on another guest")).ok, true)
  assert.equal((await chatHistory(host, room.id)).messages.filter(message => message.type === "message").length, 6)
})

test("membership and role changes produce ordered system messages for remaining guests", async t => {
  const { connect } = await startServer(t)
  const [host, viewer] = await Promise.all([connect(), connect()])
  const room = await create(host, "Host")
  await join(viewer, room.id, "Viewer")
  const notices = []
  viewer.on("chat-message", message => notices.push(message))
  const promotion = { roomId: room.id, targetId: viewer.guestId, enabled: true }
  assert.equal((await request(host, "set-moderator", promotion)).ok, true)
  assert.equal((await request(host, "set-moderator", promotion)).ok, true)
  const fromMod = await sendChat(viewer, room.id, "as-mod", "Hi")
  assert.equal(fromMod.message.role, "moderator")
  assert.equal((await request(host, "set-moderator", { ...promotion, enabled: false })).ok, true)
  assert.equal((await request(host, "leave-room", { roomId: room.id })).ok, true)

  const history = await chatHistory(viewer, room.id)
  const systemMessages = history.messages.filter(message => message.type === "system")
  assert.deepEqual(systemMessages.map(message => message.content), [
    "Host joined the room.", "Viewer joined the room.", "Viewer was promoted to moderator.",
    "Viewer is now a participant.", "Host left the room.", "Viewer is now the host."
  ])
  assert.ok(systemMessages.every(message => message.senderId === null && message.role === "system"))
  assert.deepEqual(notices.filter(message => message.type === "system"), systemMessages.slice(2))
  assert.equal((await sendChat(host, room.id, "after-leave", "Hi")).error.code, "NOT_IN_ROOM")
})

test("loads port and frontend origins from environment configuration", () => {
  const { port, allowedFrontendOrigins, disconnectGraceMs, roomInactivityMs, queueCapacity, limits } = loadConfig({
    PORT: "4100",
    ALLOWED_FRONTEND_ORIGINS: "http://localhost:5180, https://watch.example"
  })
  assert.deepEqual({ port, allowedFrontendOrigins, disconnectGraceMs, roomInactivityMs, queueCapacity }, {
    port: 4100,
    allowedFrontendOrigins: ["http://localhost:5180", "https://watch.example"],
    disconnectGraceMs: 30000,
    roomInactivityMs: 300000,
    queueCapacity: 20
  })
  assert.throws(() => loadConfig({ PORT: "invalid" }), /PORT/)
  assert.throws(() => loadConfig({ ALLOWED_FRONTEND_ORIGINS: "*" }), /ALLOWED_FRONTEND_ORIGINS/)
  assert.throws(() => loadConfig({ RECONNECT_GRACE_MS: "-1" }), /RECONNECT_GRACE_MS/)
  assert.throws(() => loadConfig({ ROOM_INACTIVITY_MS: "bad" }), /ROOM_INACTIVITY_MS/)
  assert.equal(loadConfig({ QUEUE_CAPACITY: "40" }).queueCapacity, 40)
  assert.throws(() => loadConfig({ QUEUE_CAPACITY: "101" }), /QUEUE_CAPACITY/)
  assert.equal(limits.socketPayloadBytes, 16_384)
  assert.equal(loadConfig({ ROOM_CAPACITY: "15", RATE_JOIN_IP_PER_MINUTE: "4" }).limits.roomCapacity, 15)
  assert.throws(() => loadConfig({ RATE_JOIN_IP_PER_MINUTE: "0" }), /RATE_JOIN_IP_PER_MINUTE/)
  assert.throws(() => loadConfig({ TRUSTED_PROXY_IPS: "proxy.example" }), /TRUSTED_PROXY_IPS/)
})

test("a member can add unique videos within capacity and only the host can manage the order", async t => {
  const { connect } = await startServer(t, { queueCapacity: 2 })
  const [host, guest, outsider] = await Promise.all([connect(), connect(), connect()])
  const { id: roomId, playback } = await create(host, "Host")
  await join(guest, roomId, "Guest")
  await create(outsider, "Other room")
  const outsideEvents = []
  outsider.on("queue-state", (...args) => outsideEvents.push(args))
  const hostView = once(host, "queue-state", { signal: AbortSignal.timeout(3000) })
  const added = await request(guest, "add-queue-video", { roomId, videoId: FIRST_QUEUED, addedBy: host.guestId, createdAt: 0 })
  assert.equal(added.ok, true)
  const [first] = added.queue.items
  assert.equal(first.addedBy, guest.guestId)
  assert.equal(first.videoId, FIRST_QUEUED)
  assert.ok(Number.isFinite(first.createdAt) && first.createdAt > 0)
  assert.deepEqual(await hostView, [added.queue, roomId])

  const add = (videoId, by = guest) => request(by, "add-queue-video", { roomId, videoId })
  assert.equal((await add("https://youtu.be/" + FIRST_QUEUED)).error.code, "INVALID_VIDEO")
  assert.equal((await add(FIRST_QUEUED)).error.code, "DUPLICATE_VIDEO")
  assert.equal((await add(playback.videoId)).error.code, "DUPLICATE_VIDEO")
  assert.equal((await add(SECOND_QUEUED, outsider)).error.code, "NOT_IN_ROOM")
  assert.equal((await request(outsider, "get-queue-video-title", { roomId, itemId: first.id })).error.code, "NOT_IN_ROOM")
  const second = await add(SECOND_QUEUED)
  assert.equal(second.ok, true)
  assert.equal(second.queue.capacity, 2)
  assert.equal((await add("abcdefghijk")).error.code, "QUEUE_FULL")
  assert.deepEqual(outsideEvents, [])

  const move = { roomId, itemId: first.id, toIndex: 1, queueVersion: second.queue.version }
  const skip = { roomId, videoId: playback.videoId, version: playback.version, queueVersion: second.queue.version }
  for (const [event, payload] of [
    ["move-queue-video", move], ["remove-queue-video", { roomId, itemId: first.id }], ["skip-video", skip],
    ["video-ended", { ...skip, duration: 10 }]
  ]) {
    assert.equal((await request(guest, event, payload)).error.code, "FORBIDDEN")
  }
  assert.equal((await request(host, "move-queue-video", { ...move, toIndex: 2 })).error.code, "INVALID_QUEUE_POSITION")
  const moved = await request(host, "move-queue-video", move)
  assert.deepEqual(moved.queue.items.map(item => item.videoId), [SECOND_QUEUED, FIRST_QUEUED])
  assert.equal((await request(host, "move-queue-video", move)).error.code, "STALE_QUEUE")
  assert.equal((await request(host, "skip-video", skip)).error.code, "STALE_QUEUE")

  const removed = await request(host, "remove-queue-video", { roomId, itemId: first.id })
  assert.deepEqual(removed.queue.items.map(item => item.videoId), [SECOND_QUEUED])
  assert.equal((await request(host, "remove-queue-video", { roomId, itemId: first.id })).error.code, "QUEUE_ITEM_NOT_FOUND")
  assert.equal((await request(host, "get-queue-video-title", { roomId, itemId: first.id })).error.code, "QUEUE_ITEM_NOT_FOUND")
})

test("concurrent end reports advance playback and the room queue once, then stop when empty", async t => {
  const { connect } = await startServer(t)
  const [host, moderator, viewer] = await Promise.all([connect(), connect(), connect()])
  const { id: roomId, playback } = await create(host, "Host")
  await join(moderator, roomId, "Moderator")
  assert.equal((await request(host, "set-moderator", { roomId, targetId: moderator.guestId, enabled: true })).ok, true)
  for (const videoId of [FIRST_QUEUED, SECOND_QUEUED]) {
    assert.equal((await request(host, "add-queue-video", { roomId, videoId })).ok, true)
  }
  await join(viewer, roomId, "Viewer")
  const waiting = await request(host, "video-ended", { roomId, videoId: playback.videoId, version: playback.version, duration: 1 })
  assert.equal(waiting.error.code, "STALE_PLAYBACK")
  assert.equal((await request(host, "play", { roomId })).ok, true)
  const seek = await request(host, "seek", { roomId, seconds: 30 })
  const ended = { roomId, videoId: seek.state.videoId, version: seek.state.version, duration: 30 }
  assert.equal((await request(host, "video-ended", { ...ended, videoId: SECOND_QUEUED })).error.code, "STALE_PLAYBACK")
  assert.equal((await request(host, "video-ended", { ...ended, version: ended.version - 1 })).error.code, "STALE_PLAYBACK")
  assert.equal((await request(host, "video-ended", { ...ended, duration: 0 })).error.code, "INVALID_DURATION")
  assert.equal((await request(host, "video-ended", { ...ended, duration: 1000 })).error.code, "NOT_AT_VIDEO_END")
  // Flush earlier playback broadcasts before observing the next transition.
  await request(viewer, "get-playback-state", { roomId })

  const delivery = once(viewer, "playback-state", { signal: AbortSignal.timeout(3000) })
  const results = await Promise.all([request(host, "video-ended", ended), request(moderator, "video-ended", ended)])
  const accepted = results.find(result => result.ok)
  assert.equal(results.find(result => !result.ok).error.code, "STALE_PLAYBACK")
  assert.equal(accepted.state.videoId, FIRST_QUEUED)
  assert.equal(accepted.state.version, seek.state.version + 1)
  assert.equal(accepted.state.isPlaying, true)
  assert.equal(accepted.state.currentTime, 0)
  assert.deepEqual(accepted.queue.items.map(item => item.videoId), [SECOND_QUEUED])
  assert.deepEqual(await delivery, [accepted.state, roomId, accepted.queue])

  const manual = { roomId, videoId: accepted.state.videoId, version: accepted.state.version, queueVersion: accepted.queue.version }
  const skipped = await request(host, "skip-video", manual)
  assert.equal(skipped.state.videoId, SECOND_QUEUED)
  assert.deepEqual(skipped.queue.items, [])
  assert.equal((await request(host, "skip-video", manual)).error.code, "STALE_PLAYBACK")
  const finalSeek = await request(host, "seek", { roomId, seconds: 15 })
  const last = await request(moderator, "video-ended", { roomId, videoId: SECOND_QUEUED, version: finalSeek.state.version, duration: 15 })
  assert.equal(last.ok, true)
  assert.equal(last.state.isPlaying, false)
  assert.equal(last.state.currentTime, 15)
})

test("resuming restores the latest queue and choosing a queued video directly removes its item", async t => {
  const { connect, issueGuest } = await startServer(t, { disconnectGraceMs: 30000 })
  const session = await issueGuest()
  const [host, viewer] = await Promise.all([connect(), connect(session)])
  const { id: roomId } = await create(host, "Host")
  const add = videoId => request(host, "add-queue-video", { roomId, videoId })
  await add(FIRST_QUEUED)
  assert.equal((await join(viewer, roomId, "Viewer")).queue.items[0].videoId, FIRST_QUEUED)
  const offline = receiveRoster(host, roomId, 2, users => users.some(user => user.connectionStatus === "reconnecting"))
  viewer.disconnect()
  await offline

  const change = await request(host, "change-video", { roomId, videoId: FIRST_QUEUED })
  assert.equal(change.state.videoId, FIRST_QUEUED)
  assert.deepEqual(change.queue.items, [])
  const current = await add(SECOND_QUEUED)
  const returning = await connect(session)
  const resumed = await request(returning, "resume-room", { roomId })
  assert.equal(resumed.ok, true)
  assert.deepEqual(resumed.room.queue, current.queue)
  assert.deepEqual(resumed.room.playback, change.state)
})

test("serves a health check with the configured HTTP CORS policy", async t => {
  const { url } = await startServer(t, { hsts: true })
  const response = await fetch(url + "/health", { headers: { Origin: FRONTEND_ORIGIN } })

  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { status: "ok" })
  assert.equal(response.headers.get("access-control-allow-origin"), FRONTEND_ORIGIN)
  assert.equal(response.headers.get("x-powered-by"), null)
  assert.equal(response.headers.get("x-content-type-options"), "nosniff")
  assert.equal(response.headers.get("x-frame-options"), "DENY")
  assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/)
  assert.match(response.headers.get("strict-transport-security"), /^max-age=\d+/)

  const denied = await fetch(url + "/guest-session", { method: "POST", headers: { Origin: "https://different.example" } })
  assert.equal(denied.status, 403)
  assert.equal(denied.headers.get("access-control-allow-origin"), null)
  assert.equal((await denied.json()).error.code, "ORIGIN_NOT_ALLOWED")
  const invalid = await fetch(url + "/guest-session", { method: "POST", body: "{}" })
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).error.code, "INVALID_PAYLOAD")
})

test("applies the origin policy to polling and WebSocket handshakes", async t => {
  const { newClient, issueGuest } = await startServer(t)
  const { token } = await issueGuest()

  for (const transport of ["polling", "websocket"]) {
    const allowed = newClient({
      auth: { token },
      transports: [transport],
      extraHeaders: { Origin: FRONTEND_ORIGIN }
    })
    const connected = receive(allowed, "connect")
    allowed.connect()
    await connected

    const blocked = newClient({
      auth: { token },
      transports: [transport],
      extraHeaders: { Origin: "http://localhost:9999" }
    })
    const denied = receive(blocked, "connect_error")
    blocked.connect()
    await denied
    assert.equal(blocked.connected, false)
  }
})

test("creates unique room codes with a complete snapshot and idempotent creates", async t => {
  const { connect } = await startServer(t)
  const host = await connect()
  const anotherHost = await connect()
  const room = await create(host, "  Host  ", "  Friday films  ")

  assert.match(room.id, /^[A-HJ-NP-Z2-9]{6}$/)
  assert.equal(room.name, "Friday films")
  assert.equal(room.hostId, host.guestId)
  assert.deepEqual(room.participants, [{ id: host.guestId, name: "Host", role: "host", connectionStatus: "connected" }])
  assert.ok(Number.isFinite(Date.parse(room.createdAt)))
  assert.equal(room.maxCapacity, 10)
  assert.deepEqual(room.settings, { removedGuestRejoin: "blocked" })
  assert.deepEqual(await create(host, "Host", "Friday films"), room)

  const another = await create(anotherHost, "Another")
  assert.notEqual(another.id, room.id)
  assert.equal(another.name, "Another's room")
})

test("rejects invalid payloads and joining a missing code does not create it", async t => {
  const { connect } = await startServer(t)
  const client = await connect()
  const invalid = [
    ["create-room", null, "INVALID_PAYLOAD"],
    ["create-room", { username: " " }, "INVALID_USERNAME"],
    ["create-room", { username: "x".repeat(33) }, "INVALID_USERNAME"],
    ["create-room", { username: "Host", roomName: 5 }, "INVALID_ROOM_NAME"],
    ["join-room", { roomId: "bad!", username: "Host" }, "INVALID_ROOM_CODE"],
    ["join-room", { roomId: "000000", username: "" }, "INVALID_USERNAME"],
    ["join-room", { roomId: "000000", username: "Host" }, "ROOM_NOT_FOUND"],
    ["join-room", { roomId: "000000", username: "Host" }, "ROOM_NOT_FOUND"],
    ["leave-room", {}, "INVALID_ROOM_CODE"]
  ]

  for (const [event, payload, code] of invalid) {
    const result = await request(client, event, payload)
    assert.equal(result.ok, false)
    assert.equal(result.error.code, code)
    assert.ok(result.error.message)
  }

  assert.equal((await create(client, "Host")).hostId, client.guestId)
})

test("updates both rosters, preserves roles on repeated joins, and registers listeners once", async t => {
  const { io, connect } = await startServer(t)
  const host = await connect()
  const secondGuest = await connect()
  const viewer = await connect()
  const created = await create(host, "Host")
  const hostUpdate = receiveRoster(host, created.id, 2)
  const guestUpdate = receiveRoster(secondGuest, created.id, 2)

  const room = await join(secondGuest, created.id.toLowerCase(), "Guest")
  const expected = [...created.participants, { id: secondGuest.guestId, name: "Guest", role: "participant", connectionStatus: "connected" }]
  assert.deepEqual(room.participants, expected)
  assert.deepEqual(await hostUpdate, expected)
  assert.deepEqual(await guestUpdate, expected)
  assert.deepEqual(await join(secondGuest, created.id, "Guest again"), room)

  const updated = await join(viewer, room.id, "Viewer")
  assert.deepEqual(updated.participants, [...expected, { id: viewer.guestId, name: "Viewer", role: "participant", connectionStatus: "connected" }])
  const hostSocket = io.sockets.sockets.get(host.id)
  for (const event of ["create-room", "join-room", "leave-room", "play", "pause", "change-video", "disconnect"]) {
    assert.equal(hostSocket.listenerCount(event), 1, event)
  }
})

test("enforces room capacity, permits an existing member to retry, and retains the room on a failed switch", async t => {
  const { io, connect } = await startServer(t)
  const host = await connect()
  const created = await create(host, "Host")
  for (let i = 1; i < created.maxCapacity; i++) {
    const member = await connect()
    const joined = await join(member, created.id, "Guest " + i)
    assert.equal(joined.participants.length, i + 1)
  }

  assert.equal((await join(host, created.id, "Host")).participants.length, created.maxCapacity)
  const outsider = await connect()
  const previous = await create(outsider, "Outsider")
  const denied = await request(outsider, "join-room", { roomId: created.id, username: "Outsider" })
  assert.equal(denied.ok, false)
  assert.equal(denied.error.code, "ROOM_FULL")
  assert.ok(io.sockets.sockets.get(outsider.id).rooms.has("watch-party:" + previous.id))
  assert.ok(!io.sockets.sockets.get(outsider.id).rooms.has("watch-party:" + created.id))
})

test("explicit leave updates the roster, transfers the host, and deletes an empty room", async t => {
  const { io, connect } = await startServer(t)
  const host = await connect()
  const guest = await connect()
  const room = await create(host, "Host")
  await join(guest, room.id, "Guest")

  const roster = receiveRoster(guest, room.id, 1)
  const left = { ok: true, roomId: room.id }
  assert.deepEqual(await request(host, "leave-room", { roomId: room.id }), left)
  assert.deepEqual(await request(host, "leave-room", { roomId: room.id }), left)
  assert.deepEqual(await roster, [{ id: guest.guestId, name: "Guest", role: "host", connectionStatus: "connected" }])
  assert.equal((await join(guest, room.id, "Guest")).hostId, guest.guestId)
  assert.ok(!io.sockets.sockets.get(host.id).rooms.has("watch-party:" + room.id))
  assert.equal(host.connected, true)

  assert.deepEqual(await request(guest, "leave-room", { roomId: room.id }), left)
  const missing = await request(host, "join-room", { roomId: room.id, username: "Host" })
  assert.equal(missing.error.code, "ROOM_NOT_FOUND")
})

test("disconnects remove members and close the last participant's room", async t => {
  const { io, connect } = await startServer(t)
  const host = await connect()
  const guest = await connect()
  const room = await create(host, "Host")
  await join(guest, room.id, "Guest")

  const roster = receiveRoster(host, room.id, 1)
  guest.disconnect()
  assert.deepEqual(await roster, room.participants)
  const disconnected = receive(io.sockets.sockets.get(host.id), "disconnect")
  host.disconnect()
  await disconnected

  const next = await connect()
  const missing = await request(next, "join-room", { roomId: room.id, username: "Next" })
  assert.equal(missing.error.code, "ROOM_NOT_FOUND")
})

test("successful switches detach old transport rooms and playback stays isolated", async t => {
  const { io, connect } = await startServer(t)
  const firstHost = await connect()
  const secondHost = await connect()
  const guest = await connect()
  const first = await create(firstHost, "First host")
  const second = await create(secondHost, "Second host")
  await join(guest, first.id, "Guest")

  const oldRoster = receiveRoster(firstHost, first.id, 1)
  const newRoster = receiveRoster(secondHost, second.id, 2)
  const joined = await join(guest, second.id, "Guest")
  assert.deepEqual(await oldRoster, first.participants)
  assert.deepEqual(await newRoster, joined.participants)
  const guestSocket = io.sockets.sockets.get(guest.id)
  assert.deepEqual([...guestSocket.rooms], [guest.id, "watch-party:" + second.id])

  await request(guest, "leave-room", { roomId: first.id })
  assert.ok(guestSocket.rooms.has("watch-party:" + second.id))
  const guestEvents = []
  const secondHostEvents = []
  guest.on("playback-state", (...args) => guestEvents.push(args))
  secondHost.on("playback-state", (...args) => secondHostEvents.push(args))

  // Acknowledging a retry on the first socket marks its earlier play packet as processed.
  firstHost.emit("play", { roomId: first.id })
  await join(firstHost, first.id, "First host")

  const videoId = "dQw4w9WgXcQ"
  const play = await request(secondHost, "play", { roomId: second.id })
  const pause = await request(secondHost, "pause", { roomId: second.id })
  const change = await request(secondHost, "change-video", { roomId: second.id, videoId })
  await request(guest, "get-playback-state", { roomId: second.id })

  const snapshots = [play, pause, change].map(result => [result.state, second.id])
  assert.deepEqual(guestEvents, snapshots)
  assert.deepEqual(secondHostEvents, snapshots)
})

test("ignores malformed playback events and keeps the connection usable", async t => {
  const { connect } = await startServer(t)
  const client = await connect()
  client.emit("play", null)
  client.emit("pause")
  client.emit("change-video", null)
  assert.equal((await create(client, "Host")).hostId, client.guestId)
})

test("validates session credentials and restores the stable host after a short disconnect", async t => {
  const { url, newClient, connect, issueGuest, io } = await startServer(t, { disconnectGraceMs: 1000 })
  const session = await issueGuest()
  assert.equal(session.userId === session.token, false)
  assert.ok(session.expiresAt > Date.now())

  const badOrigin = await fetch(url + "/guest-session", { method: "POST", headers: { Origin: "http://localhost:9999" } })
  assert.equal(badOrigin.status, 403)
  for (const auth of [{}, { token: "x".repeat(43), userId: session.userId }]) {
    const rejected = newClient({ auth })
    const denied = receive(rejected, "connect_error")
    rejected.connect()
    assert.equal((await denied).data.code, "INVALID_GUEST_SESSION")
  }

  const firstSocket = await connect(session)
  const originalSocketId = firstSocket.id
  const room = await create(firstSocket, "Host")
  assert.notEqual(room.hostId, originalSocketId)
  assert.equal(JSON.stringify(room).includes(session.token), false)
  const disconnected = receive(io.sockets.sockets.get(originalSocketId), "disconnect")
  firstSocket.disconnect()
  await disconnected

  const secondSocket = await connect(session)
  assert.notEqual(secondSocket.id, originalSocketId)
  assert.equal((await request(secondSocket, "play", { roomId: room.id })).error.code, "NOT_IN_ROOM")
  assert.equal((await join(secondSocket, room.id, "Display name")).hostId, room.hostId)
  assert.deepEqual((await join(secondSocket, room.id, "Host")).participants, room.participants)
  assert.equal((await request(secondSocket, "play", { roomId: room.id })).ok, true)
})

test("releases the previous membership when a guest reconnects without rejoining", async t => {
  const { connect, issueGuest, io } = await startServer(t, { disconnectGraceMs: 500 })
  const session = await issueGuest()
  const host = await connect(session)
  const guest = await connect()
  const room = await create(host, "Host")
  await join(guest, room.id, "Guest")

  const updated = receiveRoster(guest, room.id, 1)
  const disconnected = receive(io.sockets.sockets.get(host.id), "disconnect")
  host.disconnect()
  await disconnected
  const reconnected = await connect(session)

  assert.deepEqual(await updated, [{ id: guest.guestId, name: "Guest", role: "host", connectionStatus: "connected" }])
  const rejoined = await join(reconnected, room.id, "Host")
  assert.equal(rejoined.hostId, guest.guestId)
  assert.equal(rejoined.participants.find(user => user.id === session.userId).role, "participant")
})

test("expires a live session and rejects reuse of its credential", async t => {
  const { newClient, connect, issueGuest } = await startServer(t, { guestSessionTtlMs: 700 })
  const session = await issueGuest()
  const client = await connect(session)
  assert.equal(await receive(client, "disconnect"), "io server disconnect")

  const expired = newClient({ auth: { token: session.token } })
  const denied = receive(expired, "connect_error")
  expired.connect()
  assert.equal((await denied).data.code, "INVALID_GUEST_SESSION")
})

test("rejects participant playback and forged authority without broadcasting changes", async t => {
  const { connect } = await startServer(t)
  const host = await connect()
  const participant = await connect()
  const outsider = await connect()
  const room = await create(host, "Same name")
  const duplicateName = await request(participant, "join-room", { roomId: room.id, username: "ＳＡＭＥ  NAME" })
  assert.equal(duplicateName.error.code, "USERNAME_IN_USE")
  const participantRoom = await join(participant, room.id, "Other name")
  assert.equal(participantRoom.participants[1].role, "participant")

  const events = []
  host.on("playback-state", state => events.push(state))

  const claimed = { roomId: room.id, userId: host.guestId, role: "host", username: "Same name" }
  for (const action of ["play", "pause", "seek", "change-video", "set-playback-rate", "set-moderator", "remove-member", "transfer-host", "close-room"]) {
    const payload = { ...claimed, seconds: 18, videoId: "dQw4w9WgXcQ", playbackRate: 2, targetId: participant.guestId, enabled: true }
    const denied = await request(participant, action, payload)
    assert.equal(denied.error.code, "FORBIDDEN", action)
  }

  const otherRoom = await create(outsider, "Other host")
  assert.notEqual(otherRoom.id, room.id)
  assert.equal((await request(outsider, "play", claimed)).error.code, "NOT_IN_ROOM")
  assert.equal((await request(outsider, "get-playback-state", claimed)).error.code, "NOT_IN_ROOM")
  assert.equal((await request(host, "remove-member", { roomId: room.id, targetId: outsider.guestId })).error.code, "MEMBER_NOT_FOUND")
  assert.equal((await request(host, "seek", { roomId: room.id, seconds: -1 })).error.code, "INVALID_POSITION")
  assert.equal((await request(host, "change-video", { roomId: room.id, videoId: "invalid" })).error.code, "INVALID_VIDEO")
  assert.equal((await request(host, "set-playback-rate", { roomId: room.id, playbackRate: 99 })).error.code, "INVALID_PLAYBACK_RATE")
  assert.deepEqual((await request(participant, "get-playback-state", { roomId: room.id })).state, room.playback)
  assert.deepEqual(await join(host, room.id, "Same name"), participantRoom)
  assert.deepEqual(events, [])
})

test("synchronizes moderator changes and limits moderator actions to the documented targets", async t => {
  const { connect, issueGuest, io } = await startServer(t)
  const host = await connect()
  const moderator = await connect()
  const secondModerator = await connect()
  const guestSession = await issueGuest()
  const guest = await connect(guestSession)
  const room = await create(host, "Host")
  await join(moderator, room.id, "Moderator")
  await join(secondModerator, room.id, "Second moderator")
  await join(guest, room.id, "Guest")

  const whenPromoted = receiveRoster(moderator, room.id, 4, users =>
    users.some(user => user.id === moderator.guestId && user.role === "moderator")
  )
  assert.equal((await request(host, "set-moderator", { roomId: room.id, targetId: moderator.guestId, enabled: true })).ok, true)
  await whenPromoted
  await request(host, "set-moderator", { roomId: room.id, targetId: secondModerator.guestId, enabled: true })

  for (const event of ["play", "pause", "seek"]) {
    const delivery = once(host, "playback-state", { signal: AbortSignal.timeout(3000) })
    const result = await request(moderator, event, { roomId: room.id, seconds: 12 })
    assert.equal(result.ok, true)
    assert.deepEqual(await delivery, [result.state, room.id])
    if (event === "seek") assert.equal(result.state.currentTime, 12)
  }
  for (const event of ["set-moderator", "transfer-host", "change-video", "set-playback-rate", "close-room"]) {
    const denied = await request(moderator, event, {
      roomId: room.id, targetId: guest.guestId, enabled: true, videoId: "dQw4w9WgXcQ", playbackRate: 1.5
    })
    assert.equal(denied.error.code, "FORBIDDEN", event)
  }
  for (const targetId of [host.guestId, secondModerator.guestId, moderator.guestId]) {
    const denied = await request(moderator, "remove-member", { roomId: room.id, targetId })
    assert.equal(denied.error.code, "FORBIDDEN")
  }

  const removed = receive(guest, "room-ended")
  const updated = receiveRoster(host, room.id, 3)
  assert.equal((await request(moderator, "remove-member", { roomId: room.id, targetId: guest.guestId })).ok, true)
  assert.equal((await removed).reason, "removed")
  assert.equal((await updated).some(user => user.id === guest.guestId), false)
  assert.equal(io.sockets.sockets.get(guest.id).rooms.has("watch-party:" + room.id), false)
  assert.equal((await request(guest, "play", { roomId: room.id })).error.code, "NOT_IN_ROOM")

  const reconnected = await connect(guestSession)
  const rejoin = await request(reconnected, "join-room", { roomId: room.id, username: "Renamed guest" })
  assert.equal(rejoin.error.code, "ROOM_BANNED")
  assert.equal(reconnected.guestId, guest.guestId)

  const demoted = receiveRoster(moderator, room.id, 3, users =>
    users.some(user => user.id === moderator.guestId && user.role === "participant")
  )
  assert.equal((await request(host, "set-moderator", { roomId: room.id, targetId: moderator.guestId, enabled: false })).ok, true)
  await demoted
  assert.equal((await request(moderator, "pause", { roomId: room.id })).error.code, "FORBIDDEN")

  const moderatorRemoved = receive(secondModerator, "room-ended")
  assert.equal((await request(host, "remove-member", { roomId: room.id, targetId: secondModerator.guestId })).ok, true)
  assert.equal((await moderatorRemoved).reason, "removed")
})

test("transfers ownership and only the new host can close the room", async t => {
  const { connect, io } = await startServer(t)
  const formerHost = await connect()
  const newHost = await connect()
  const room = await create(formerHost, "Host")
  await join(newHost, room.id, "Guest")

  const roster = receiveRoster(newHost, room.id, 2, users =>
    users.some(user => user.id === newHost.guestId && user.role === "host")
  )
  assert.equal((await request(formerHost, "transfer-host", { roomId: room.id, targetId: newHost.guestId })).ok, true)
  assert.deepEqual((await roster).map(user => [user.id, user.role]), [
    [formerHost.guestId, "participant"], [newHost.guestId, "host"]
  ])
  assert.equal((await request(formerHost, "close-room", { roomId: room.id })).error.code, "FORBIDDEN")
  const notices = Promise.all([receive(formerHost, "room-ended"), receive(newHost, "room-ended")])
  assert.equal((await request(newHost, "close-room", { roomId: room.id })).ok, true)
  for (const notice of await notices) {
    assert.equal(notice.roomId, room.id)
    assert.equal(notice.reason, "closed")
  }

  for (const client of [formerHost, newHost]) {
    assert.equal(io.sockets.sockets.get(client.id).rooms.has("watch-party:" + room.id), false)
    assert.equal((await request(client, "join-room", { roomId: room.id, username: "Guest" })).error.code, "ROOM_NOT_FOUND")
  }
})

test("late joiners receive the complete active snapshot and can probe server time", async t => {
  const { connect } = await startServer(t)
  const host = await connect()
  const viewer = await connect()
  const room = await create(host, "Host")
  const { roomId } = await request(host, "seek", { roomId: room.id, seconds: 42 })
  assert.equal((await request(host, "set-playback-rate", { roomId, playbackRate: 1.5 })).ok, true)
  const started = await request(host, "play", { roomId })
  assert.equal(started.state.currentTime, 42)
  assert.equal(started.state.playbackRate, 1.5)
  assert.equal(started.state.isPlaying, true)
  assert.deepEqual((await join(viewer, roomId, "Viewer")).playback, started.state)

  const clock = await request(viewer, "playback-clock", {})
  assert.ok(clock.serverTime >= started.state.updatedAt)
})

test("simultaneous host and moderator commands are serialized by server version", async t => {
  const { connect } = await startServer(t)
  const host = await connect()
  const moderator = await connect()
  const room = await create(host, "Host")
  await join(moderator, room.id, "Moderator")
  await request(host, "set-moderator", { roomId: room.id, targetId: moderator.guestId, enabled: true })

  const updates = []
  host.on("playback-state", state => updates.push(state))
  const [played, paused] = await Promise.all([
    request(host, "play", { roomId: room.id }),
    request(moderator, "pause", { roomId: room.id })
  ])
  assert.equal(played.ok && paused.ok, true)
  const ordered = [played.state, paused.state].sort((first, second) => first.version - second.version)
  assert.deepEqual(ordered.map(state => state.version), [1, 2])
  assert.ok(ordered[1].updatedAt >= ordered[0].updatedAt)
  assert.deepEqual((await request(host, "get-playback-state", { roomId: room.id })).state, ordered[1])
  assert.deepEqual(updates, ordered)
})

test("resumes the guest's subscription, role, and latest playback across a socket replacement", async t => {
  const timers = fakeTimers()
  const { connect, issueGuest, io } = await startServer(t, { disconnectGraceMs: 30000, timers })
  const session = await issueGuest()
  const host = await connect(session)
  const moderator = await connect()
  const room = await create(host, "Host")
  const roomId = room.id
  await join(moderator, roomId, "Moderator")
  await request(host, "set-moderator", { roomId, targetId: moderator.guestId, enabled: true })

  const pending = receiveRoster(moderator, roomId, 2, members => members[0].connectionStatus === "reconnecting")
  const originalSocketId = host.id
  const disconnect = receive(io.sockets.sockets.get(originalSocketId), "disconnect")
  host.disconnect()
  await disconnect
  assert.equal((await pending)[0].role, "host")
  const staleTimer = timers.nextCallback()
  timers.advance(29000)
  const seek = await request(moderator, "seek", { roomId, seconds: 42 })

  const recovered = await connect(session)
  assert.notEqual(recovered.id, originalSocketId)
  assert.equal((await request(recovered, "play", { roomId })).error.code, "NOT_IN_ROOM")
  const notice = receiveRoster(moderator, roomId, 2, members => members[0].connectionStatus === "connected")
  const result = await request(recovered, "resume-room", { roomId })
  assert.equal(result.ok, true)
  assert.equal(result.userId, session.userId)
  assert.deepEqual(result.room.playback, seek.state)
  assert.equal((await notice)[0].role, "host")
  assert.deepEqual(await request(recovered, "resume-room", { roomId }), result)
  assert.equal(io.sockets.sockets.get(recovered.id).rooms.has("watch-party:" + roomId), true)

  staleTimer()
  timers.advance(2000)
  assert.equal((await request(recovered, "get-playback-state", { roomId })).ok, true)

  const replaced = receive(recovered, "guest-session-ended")
  const latest = await connect(session)
  assert.equal((await replaced).reason, "replaced")
  const again = await request(latest, "resume-room", { roomId })
  assert.deepEqual(again.room.participants, result.room.participants)
  assert.equal(again.room.hostId, session.userId)
})

test("an expired host reservation promotes the earliest connected moderator before participants", async t => {
  const timers = fakeTimers()
  const { connect, issueGuest, io } = await startServer(t, { disconnectGraceMs: 30000, timers })
  const hostSession = await issueGuest()
  const host = await connect(hostSession)
  const firstParticipant = await connect()
  const offlineModerator = await connect()
  const onlineModerator = await connect()
  const room = await create(host, "Host")
  const roomId = room.id
  await join(firstParticipant, roomId, "First")
  await join(offlineModerator, roomId, "Offline moderator")
  await join(onlineModerator, roomId, "Online moderator")
  for (const moderator of [offlineModerator, onlineModerator]) {
    await request(host, "set-moderator", { roomId, targetId: moderator.guestId, enabled: true })
  }

  for (const departing of [host, offlineModerator]) {
    const left = receive(io.sockets.sockets.get(departing.id), "disconnect")
    departing.disconnect()
    await left
  }
  const promoted = receiveRoster(firstParticipant, roomId, 2, members =>
    members.some(member => member.id === onlineModerator.guestId && member.role === "host")
  )
  timers.advance(30000)
  assert.equal((await promoted)[0].role, "participant")
  assert.equal((await request(onlineModerator, "play", { roomId })).ok, true)

  const lateHost = await connect(hostSession)
  assert.equal((await request(lateHost, "resume-room", { roomId })).error.code, "MEMBERSHIP_EXPIRED")
  const voluntary = receiveRoster(firstParticipant, roomId, 1)
  await request(onlineModerator, "leave-room", { roomId })
  assert.equal((await voluntary)[0].role, "host")
})

test("abandoned rooms can be reoccupied before inactivity cleanup and expire afterward", async t => {
  const timers = fakeTimers()
  const { connect, io } = await startServer(t, { disconnectGraceMs: 30, roomInactivityMs: 90, timers })
  const host = await connect()
  const newcomer = await connect()
  const room = await create(host, "Host")
  const roomId = room.id
  const firstDisconnect = receive(io.sockets.sockets.get(host.id), "disconnect")
  host.disconnect()
  await firstDisconnect
  timers.advance(30)

  const abandonedTimer = timers.nextCallback()
  assert.equal((await request(newcomer, "resume-room", { roomId })).error.code, "MEMBERSHIP_EXPIRED")
  assert.equal((await join(newcomer, roomId, "Newcomer")).hostId, newcomer.guestId)
  abandonedTimer()
  timers.advance(90)
  assert.equal((await request(newcomer, "get-playback-state", { roomId })).ok, true)

  const secondDisconnect = receive(io.sockets.sockets.get(newcomer.id), "disconnect")
  newcomer.disconnect()
  await secondDisconnect
  timers.advance(119)
  const visitor = await connect()
  assert.equal((await request(visitor, "resume-room", { roomId })).error.code, "MEMBERSHIP_EXPIRED")
  timers.advance(1)
  assert.equal((await request(visitor, "resume-room", { roomId })).error.code, "ROOM_EXPIRED")
})

test("a new server cannot resume the previous server's room", async t => {
  const original = await startServer(t)
  const oldSession = await original.issueGuest()
  const host = await original.connect(oldSession)
  const room = await create(host, "Host")

  const restarted = await startServer(t)
  const stale = restarted.newClient({ auth: { token: oldSession.token } })
  const denial = receive(stale, "connect_error")
  stale.connect()
  assert.equal((await denial).data.code, "INVALID_GUEST_SESSION")

  const replacement = await restarted.connect()
  const recovery = await request(replacement, "resume-room", { roomId: room.id })
  assert.equal(recovery.error.code, "ROOM_EXPIRED")
})
