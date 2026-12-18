const Redis = require("ioredis")
const { createAdapter } = require("@socket.io/redis-adapter")
const { createHash, randomBytes, randomUUID } = require("node:crypto")
const { createRoomManager, generateRoomCode } = require("./roomManager")
const { createRoomChat } = require("./roomChat")
const { createVideoQueue } = require("./videoQueue")
const { createRateGuards } = require("./rateLimit")
const { appError } = require("./appErrors")

const LEASE_MS = 15_000
const RETRIES = 32
const RETRY_WINDOW_MS = 1800
const DUE_BATCH = 50

// Read the revision and its room inputs together to shorten the optimistic commit window.
const READ_ROOMS = `
local revision = redis.call('GET', KEYS[1]) or '0'
local current = false
if ARGV[1] ~= '' then current = redis.call('HGET', KEYS[2], ARGV[1]) end
local rooms = {}
local presence = {}
local seenRooms = {}
local seenGuests = {}
local function readPresence(id)
  if id ~= '' and not seenGuests[id] then
    seenGuests[id] = true
    table.insert(presence, {id, redis.call('HGET', KEYS[5], id)})
  end
end
local function readRoom(id)
  if id and id ~= '' and not seenRooms[id] then
    seenRooms[id] = true
    local fields = redis.call('HGETALL', ARGV[4] .. id)
    if #fields == 0 then return end
    table.insert(rooms, {id, fields})
    for index = 1, #fields, 2 do
      if fields[index] == 'participants' then
        for _, participant in ipairs(cjson.decode(fields[index + 1])) do
          readPresence(participant[1])
        end
        break
      end
    end
  end
end
readPresence(ARGV[1])
readRoom(current)
readRoom(ARGV[2])
readRoom(ARGV[3])
local count = false
if ARGV[3] ~= '' then count = redis.call('SCARD', KEYS[3]) end
local chatAttempts = false
if ARGV[5] == '1' then chatAttempts = redis.call('GET', KEYS[4]) end
return {revision, redis.call('TIME'), count, chatAttempts, rooms, presence}
`

// All command names and keys below come from the application. Requests never supply Redis keys.
const COMMIT = `
if (redis.call('GET', KEYS[1]) or '0') ~= ARGV[1] then return 0 end
if ARGV[4] == '1' and redis.call('EXISTS', KEYS[3]) == 0 then return -1 end
if ARGV[2] ~= '' then
  local owner = redis.call('GET', KEYS[2])
  if not owner then return -2 end
  if owner ~= ARGV[2] then return -3 end
end
for _, command in ipairs(cjson.decode(ARGV[3])) do
  redis.call(unpack(command))
end
if ARGV[3] ~= '[]' then redis.call('INCR', KEYS[1]) end
return 1
`

const ISSUE = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[1]) then return nil end
local expires = now + tonumber(ARGV[2])
redis.call('SET', KEYS[2], cjson.encode({userId = ARGV[3], expiresAt = expires}), 'PXAT', expires)
redis.call('ZADD', KEYS[1], expires, ARGV[3])
return expires
`

const RENEW = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local changed = false
local lost = {}
for _, item in ipairs(cjson.decode(ARGV[1])) do
  if redis.call('GET', item.key) == item.socketId then
    local record = cjson.decode(redis.call('HGET', KEYS[2], item.userId))
    local untilAt = math.min(now + tonumber(ARGV[2]), record.expiresAt)
    if untilAt > now then
      record.due = untilAt
      redis.call('HSET', KEYS[2], item.userId, cjson.encode(record))
      redis.call('SET', item.key, item.socketId, 'PXAT', untilAt)
      redis.call('ZADD', KEYS[3], untilAt, item.userId)
      changed = true
    else
      table.insert(lost, item.socketId)
    end
  else
    table.insert(lost, item.socketId)
  end
end
if changed then redis.call('INCR', KEYS[1]) end
return lost
`

const RATE = `
local ttl = redis.call('PTTL', KEYS[1])
if ttl > 0 then
  if tonumber(redis.call('GET', KEYS[1])) >= tonumber(ARGV[1]) then return ttl end
  redis.call('INCR', KEYS[1])
else
  local time = redis.call('TIME')
  local now = time[1] * 1000 + math.floor(time[2] / 1000)
  redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
  if redis.call('ZCARD', KEYS[2]) >= 10000 then return 1000 end
  redis.call('SET', KEYS[1], 1, 'PX', 60000)
  redis.call('ZADD', KEYS[2], now + 60000, KEYS[1])
  redis.call('PEXPIRE', KEYS[2], 60000)
end
return 0
`

function storageError() {
  return Object.assign(new Error("Shared storage unavailable"), { storageUnavailable: true })
}

function epoch([seconds, microseconds]) {
  return Number(seconds) * 1000 + Math.floor(Number(microseconds) / 1000)
}

function createRedisStorage(config) {
  const key = suffix => config.redisPrefix + ":v1:" + suffix
  const db = new Redis(config.redisUrl, {
    lazyConnect: true, enableOfflineQueue: false, connectTimeout: 3000, commandTimeout: 2500,
    maxRetriesPerRequest: 0
  })
  const pub = db.duplicate()
  const sub = db.duplicate()
  const clients = [db, pub, sub]
  let started = false
  let stopping = false
  for (const client of clients) client.on("error", () => {})

  const revisionKey = key("revision")
  const membersKey = key("membership")
  const presenceKey = key("presence")
  const dueGuests = key("due:guests")
  const dueRooms = key("due:rooms")
  const roomsKey = key("rooms")
  const sessionsKey = key("sessions")
  const lease = id => key("lease:" + id)
  const chatRate = id => key("chat-rate:" + id)
  const roomKey = id => key("room:" + id)
  const sessionKey = token => key("session:" + createHash("sha256").update(token).digest("hex"))
  const readOnly = new Set(["playback-clock", "get-playback-state", "get-chat-history", "get-room-state", "get-queue-video-title"])

  function ensureReady() {
    if (!started || stopping || clients.some(client => client.status !== "ready")) throw storageError()
  }

  async function command(operation) {
    ensureReady()
    try {
      return await operation()
    } catch {
      throw storageError()
    }
  }

  async function start(io) {
    try {
      await Promise.all(clients.map(client => client.connect()))
      let subscriptionFailed = false
      for (const method of ["subscribe", "psubscribe", "unsubscribe", "punsubscribe"]) {
        const send = sub[method].bind(sub)
        sub[method] = (...args) => send(...args).catch(() => {
          if (!started) subscriptionFailed = true
        })
      }
      // Pub/Sub messages missed during an outage are recovered from room state.
      const publish = pub.publish.bind(pub)
      pub.publish = (...args) => publish(...args).catch(() => 0)
      io.adapter(createAdapter(pub, sub, { key: key("socket.io"), requestsTimeout: 2500 }))
      // Subscription commands issued by the adapter are queued before this ping.
      await Promise.all([db.ping(), sub.ping(), pub.ping()])
      if (subscriptionFailed) throw storageError()
      started = true
    } catch {
      for (const client of clients) client.disconnect()
      throw storageError()
    }
  }

  async function readiness() {
    try {
      await command(() => Promise.all(clients.map(client => client.ping())))
      return true
    } catch {
      return false
    }
  }

  function activeRoomCount() {
    return command(() => db.eval("return redis.call('SCARD', KEYS[1]) - redis.call('ZCARD', KEYS[2])", 2, roomsKey, dueRooms))
  }

  function close() {
    stopping = true
    for (const client of clients) client.disconnect()
  }

  const sessions = {
    async issue() {
      const token = randomBytes(32).toString("base64url")
      const userId = randomUUID()
      const expiresAt = await command(() => db.eval(ISSUE, 2, sessionsKey, sessionKey(token),
        config.limits.maxGuestSessions, config.guestSessionTtlMs, userId))
      return expiresAt ? { token, userId, expiresAt } : null
    },
    async authenticate(token) {
      if (!token) return null
      const tokenKey = sessionKey(token)
      const raw = await command(() => db.get(tokenKey))
      return raw ? { ...JSON.parse(raw), tokenKey } : null
    }
  }

  const rateGuards = createRateGuards(config.rates, (limit, group) => value => {
    const fingerprint = createHash("sha256").update(value).digest("hex")
    return command(() => db.eval(RATE, 2, key("rate:" + group + ":" + fingerprint), key("rate-index:" + group), limit))
  })

  function hydrate(record, clock) {
    const metadata = JSON.parse(record.metadata)
    return {
      ...metadata,
      participants: new Map(JSON.parse(record.participants)),
      removedGuests: new Map(JSON.parse(record.removedGuests)),
      playback: JSON.parse(record.playback),
      queue: createVideoQueue(config.queueCapacity, JSON.parse(record.queue), clock),
      chat: createRoomChat({
        historyLimit: config.limits.messageHistory, rateLimit: config.rates.chat,
        stored: JSON.parse(record.chat), clock
      })
    }
  }

  function roomFields(room) {
    const { participants, removedGuests, playback, chat, queue, idleTimer, ...metadata } = room
    return {
      metadata: JSON.stringify(metadata),
      participants: JSON.stringify([...participants]),
      removedGuests: JSON.stringify([...removedGuests]),
      playback: JSON.stringify(playback),
      queue: JSON.stringify(queue.snapshot()),
      chat: JSON.stringify(chat.record())
    }
  }

  function planRoomWrites(commands, previous, rooms) {
    for (const [id, fields] of previous) {
      if (!rooms.has(id)) {
        commands.push(["DEL", roomKey(id)], ["SREM", roomsKey, id], ["ZREM", dueRooms, id])
      }
      for (const [member] of JSON.parse(fields.participants)) {
        if (!rooms.get(id)?.participants.has(member)) commands.push(["HDEL", membersKey, member])
      }
    }
    for (const [id, room] of rooms) {
      const fields = roomFields(room)
      const before = previous.get(id)
      const changes = Object.entries(fields).filter(([field, value]) => before?.[field] !== value)
      if (changes.length) commands.push(["HSET", roomKey(id), ...changes.flat()])
      if (!before) commands.push(["SADD", roomsKey, id])
      if (room.idleUntil != null) commands.push(["ZADD", dueRooms, room.idleUntil, id])
      else if (before && JSON.parse(before.metadata).idleUntil != null) commands.push(["ZREM", dueRooms, id])
      const former = new Map(before && JSON.parse(before.participants))
      for (const member of room.participants.keys()) {
        if (!former.has(member)) commands.push(["HSET", membersKey, member, id])
      }
    }
  }

  // Read only the explicitly targeted room and the guest's previous room. A revision
  // check covers the reads, including membership changes and cross-room moves.
  async function transaction({ userId, roomId, create, socket, read, guest, trackChat }, work) {
    const retryUntil = performance.now() + RETRY_WINDOW_MS
    for (let attempt = 0; attempt < RETRIES && performance.now() < retryUntil; attempt++) {
      const reservedCode = create ? generateRoomCode() : undefined
      const [revision, time, count, chatAttempts, stored, presenceRecords] = await command(() => db.eval(READ_ROOMS, 5,
        revisionKey, membersKey, roomsKey, trackChat ? chatRate(userId) : revisionKey, presenceKey,
        userId ?? "", roomId ?? "", reservedCode ?? "", roomKey(""), trackChat ? "1" : "0"))
      const now = epoch(time)
      const clock = () => now
      const records = new Map(stored.map(([id, entries]) => {
        const fields = Object.create(null)
        for (let index = 0; index < entries.length; index += 2) fields[entries[index]] = entries[index + 1]
        return [id, fields]
      }).filter(([, fields]) => fields.metadata))
      if (reservedCode && records.has(reservedCode)) continue
      const roomData = new Map([...records].map(([id, fields]) => [id, hydrate(fields, clock)]))
      const membership = new Map()
      for (const [id, room] of roomData) {
        for (const member of room.participants.keys()) membership.set(member, id)
      }
      const presence = new Map(presenceRecords.map(([id, value]) => [id, value && JSON.parse(value)]))
      const ownerFor = id => presence.get(id)?.socketId
      const audience = id => [...(roomData.get(id)?.participants.keys() ?? [])].map(ownerFor).filter(Boolean)
      const rooms = createRoomManager({
        ...config, rooms: roomData, roomByGuest: membership, roomCount: count ?? undefined,
        reservedCode, chatRateLimit: config.rates.chat, clock,
        rosterVersion: Number(revision) + (read ? 0 : 1),
        isAvailable: id => Boolean(ownerFor(id) && presence.get(id).due > now)
      })
      const commands = []
      const actor = guest && { ...guest, chatSentAt: JSON.parse(chatAttempts ?? "[]") }
      if (!read) {
        for (const id of roomData.keys()) rooms.expireIdleRoom(id)
      }
      const result = work({ rooms, guest: actor, now, presence, ownerFor, audience, commands })
      if (!read) {
        if (trackChat && JSON.stringify(actor.chatSentAt) !== (chatAttempts ?? "[]")) {
          commands.push(["SET", chatRate(userId), JSON.stringify(actor.chatSentAt), "PX", 10_000])
        }
        planRoomWrites(commands, records, roomData)
      }
      const accepted = await command(() => db.eval(COMMIT, 3, revisionKey,
        userId ? lease(userId) : revisionKey, guest?.tokenKey ?? revisionKey,
        revision, socket?.id ?? "", JSON.stringify(commands), guest ? "1" : "0"))
      if (accepted === 1) return result && { ...result, audience }
      if (accepted === -1) return { response: appError("INVALID_GUEST_SESSION", "A valid guest session is required.") }
      if (accepted === -2) return { response: appError("LEASE_LOST", "The room connection needs to be restored.") }
      if (accepted === -3) return { response: appError("SESSION_REPLACED", "This guest session was opened in another tab or connection.") }
      // Jitter keeps competing instances from retrying in lockstep.
      if (attempt + 1 < RETRIES && performance.now() < retryUntil) {
        const backoff = 2 + Math.floor(Math.random() * Math.min(4 * (attempt + 1), 45))
        await new Promise(resolve => setTimeout(resolve, backoff))
      }
    }
    throw Object.assign(new Error("Shared storage contention exceeded its retry limit"), { storageBusy: true })
  }

  function planPresence(commands, userId, record) {
    if (!record) {
      commands.push(["HDEL", presenceKey, userId], ["ZREM", dueGuests, userId], ["DEL", lease(userId)])
      return
    }
    commands.push(["HSET", presenceKey, userId, JSON.stringify(record)], ["ZADD", dueGuests, record.due, userId])
    if (record.socketId) commands.push(["SET", lease(userId), record.socketId, "PXAT", record.due])
    else commands.push(["DEL", lease(userId)])
  }

  function graceDeadline(record, now) {
    return Math.min(now + config.disconnectGraceMs, record.expiresAt)
  }

  function claim(socket) {
    const guest = socket.data.guest
    return transaction({ userId: guest.userId, guest }, ({ rooms, now, presence, commands }) => {
      const previous = presence.get(guest.userId)
      if (guest.expiresAt <= now) return { expired: true }
      let departure
      let roster
      if (previous) {
        const deadline = previous.socketId ? graceDeadline(previous, previous.due) : previous.due
        if (deadline <= now) departure = rooms.leaveRoom(guest.userId, undefined, { abandoned: true })
        else roster = rooms.markReconnecting(guest.userId)
      }
      planPresence(commands, guest.userId, {
        socketId: socket.id, expiresAt: guest.expiresAt, due: Math.min(now + LEASE_MS, guest.expiresAt)
      })
      return { departure, roster, previousSocketId: previous?.socketId }
    })
  }

  function disconnect(socket) {
    const { userId } = socket.data.guest
    return transaction({ userId }, ({ rooms, presence, commands, now }) => {
      const record = presence.get(userId)
      if (record?.socketId !== socket.id) return {}
      const due = graceDeadline(record, Math.min(now, record.due))
      if (due <= now) {
        planPresence(commands, userId, null)
        return { departure: rooms.leaveRoom(userId, undefined, { abandoned: true }) }
      }
      planPresence(commands, userId, { ...record, socketId: null, due })
      return { roster: rooms.markReconnecting(userId) }
    })
  }

  function run(socket, event, payload, work) {
    const guest = socket.data.guest
    return transaction({
      userId: guest.userId, guest, socket, roomId: payload.roomId, create: event === "create-room",
      read: readOnly.has(event), trackChat: event === "send-chat-message"
    }, context => {
      const result = work(context)
      if (event === "revoke-guest-session" && result.response.ok) {
        context.commands.push(["DEL", guest.tokenKey], ["ZREM", sessionsKey, guest.userId])
        planPresence(context.commands, guest.userId, null)
        result.departure = context.rooms.leaveRoom(guest.userId, undefined, { abandoned: true })
      }
      return result
    })
  }

  function sweepGuest(userId) {
    return transaction({ userId }, ({ rooms, presence, commands, now }) => {
      const record = presence.get(userId)
      if (!record || record.due > now) return {}
      const due = record.socketId ? graceDeadline(record, record.due) : record.due
      if (due > now) {
        planPresence(commands, userId, { ...record, socketId: null, due })
        return { roster: rooms.markReconnecting(userId), lostSocket: record.socketId }
      }
      planPresence(commands, userId, null)
      return {
        departure: rooms.leaveRoom(userId, undefined, { abandoned: true }),
        lostSocket: record.socketId, expired: record.expiresAt <= now
      }
    })
  }

  async function sweep(publish) {
    const now = epoch(await command(() => db.time()))
    const [guests, abandonedRooms] = await command(() => Promise.all([
      db.zrangebyscore(dueGuests, "-inf", now, "LIMIT", 0, DUE_BATCH),
      db.zrangebyscore(dueRooms, "-inf", now, "LIMIT", 0, DUE_BATCH)
    ]))
    for (const id of guests) publish(await sweepGuest(id))
    for (const id of abandonedRooms) {
      await transaction({ roomId: id }, ({ rooms }) => rooms.expireIdleRoom(id))
    }
  }

  async function renew(sockets) {
    if (!sockets.length) return []
    const items = sockets.map(({ id, data }) => ({ socketId: id, userId: data.guest.userId, key: lease(data.guest.userId) }))
    return command(() => db.eval(RENEW, 3, revisionKey, presenceKey, dueGuests, JSON.stringify(items), LEASE_MS))
  }

  return { start, readiness, activeRoomCount, close, sessions, rateGuards, claim, disconnect, run, sweep, renew }
}

module.exports = { createRedisStorage }
