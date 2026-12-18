const { randomInt } = require("node:crypto")
const { appError: roomError } = require("./appErrors")
const { createPlaybackState, transitionPlayback, serverTime } = require("./playbackService")
const { createRoomChat } = require("./roomChat")
const { createVideoQueue } = require("./videoQueue")
const { DEFAULT_QUEUE_CAPACITY, DEFAULT_LIMITS, DEFAULT_RATES } = require("./config")

const ROOM_CODE_LENGTH = 6
const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

function generateRoomCode() {
  return Array.from({ length: ROOM_CODE_LENGTH }, () =>
    ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)]
  ).join("")
}

function createRoomManager({
  roomInactivityMs, queueCapacity = DEFAULT_QUEUE_CAPACITY, timers, limits = DEFAULT_LIMITS,
  chatRateLimit = DEFAULT_RATES.chat, rooms = new Map(), roomByGuest = new Map(),
  roomCount, reservedCode, clock, rosterVersion, isAvailable = () => true
}) {
  const wallTime = clock ?? Date.now
  const playbackTime = clock ?? serverTime

  function generateRoomId() {
    let id
    do {
      id = generateRoomCode()
    } while (rooms.has(id))
    return id
  }

  function memberView(room, member) {
    return {
      id: member.id, name: member.name,
      connectionStatus: isAvailable(member.id) ? member.connectionStatus : "reconnecting",
      role: member.id === room.hostId ? "host" : member.role
    }
  }

  function snapshot(room) {
    return {
      id: room.id,
      ...(rosterVersion === undefined ? {} : { rosterVersion }),
      name: room.name,
      hostId: room.hostId,
      participants: [...room.participants.values()].map(member => memberView(room, member)),
      createdAt: room.createdAt,
      maxCapacity: room.maxCapacity,
      chatHistoryLimit: limits.messageHistory,
      settings: { ...room.settings },
      playback: { ...room.playback },
      queue: room.queue.snapshot()
    }
  }

  function cancelInactivity(room) {
    if (room.idleTimer) timers.clearTimeout(room.idleTimer)
    room.idleTimer = null
    room.idleUntil = null
  }

  function scheduleInactivity(room) {
    room.idleUntil = wallTime() + roomInactivityMs
    if (clock) return
    const timer = timers.setTimeout(() => {
      if (rooms.get(room.id) === room && room.idleTimer === timer && room.participants.size === 0) {
        closeRoom(room.id)
      }
    }, roomInactivityMs)
    timer.unref?.()
    room.idleTimer = timer
  }

  function assignVacantHost(room) {
    if (room.hostId) return []
    const available = [...room.participants.values()].filter(member =>
      member.connectionStatus === "connected" && isAvailable(member.id)
    )
    const successor = available.find(member => member.role === "moderator") ?? available[0]
    if (!successor) return []
    successor.role = "participant"
    room.hostId = successor.id
    return [room.chat.system(successor.name + " is now the host.")]
  }

  function leaveRoom(userId, roomId = roomByGuest.get(userId), { abandoned = false, removed = false } = {}) {
    if (!roomId || roomByGuest.get(userId) !== roomId) return null

    const room = rooms.get(roomId)
    const member = room.participants.get(userId)
    roomByGuest.delete(userId)
    room.participants.delete(userId)
    const chatMessages = [room.chat.system(member.name + (removed ? " was removed from the room." : " left the room."))]

    if (room.participants.size === 0) {
      room.hostId = null
      if (abandoned && roomInactivityMs > 0) scheduleInactivity(room)
      else closeRoom(roomId)
      return { roomId, remainingRoom: null }
    }

    if (room.hostId === userId) {
      room.hostId = null
      chatMessages.push(...assignVacantHost(room))
    }
    return { roomId, remainingRoom: snapshot(room), chatMessages }
  }

  function enterRoom(room, userId, username, expiresAt) {
    const previous = leaveRoom(userId)
    cancelInactivity(room)
    room.participants.set(userId, { id: userId, name: username, expiresAt, role: "participant", connectionStatus: "connected" })
    roomByGuest.set(userId, room.id)
    const chatMessages = [room.chat.system(username + " joined the room."), ...assignVacantHost(room)]
    return { room: snapshot(room), previous, changed: true, chatMessages }
  }

  function validateDisplayName(username, room) {
    const key = username.toLowerCase()
    if (key === "system") return roomError("USERNAME_RESERVED", "Choose a display name other than System.")
    if (room && [...room.participants.values()].some(member => member.name.toLowerCase() === key)) {
      return roomError("USERNAME_IN_USE", "This display name is already in the room. Choose another.")
    }
  }

  function createRoom(userId, username, name, expiresAt) {
    const current = rooms.get(roomByGuest.get(userId))
    if (current?.hostId === userId && current.name === name && current.participants.get(userId).name === username) {
      return restoreMember(current, userId)
    }
    const invalidName = validateDisplayName(username)
    if (invalidName) return invalidName
    if ((roomCount ?? rooms.size) >= limits.maxRooms && current?.participants.size !== 1) {
      return roomError("SERVER_ROOM_LIMIT", "The server has reached its room limit. Try again later.")
    }

    const room = {
      id: reservedCode ?? generateRoomId(),
      name,
      hostId: userId,
      participants: new Map(),
      removedGuests: new Map(),
      idleTimer: null,
      createdAt: new Date(wallTime()).toISOString(),
      maxCapacity: limits.roomCapacity,
      settings: { removedGuestRejoin: "blocked" },
      playback: createPlaybackState(playbackTime()),
      chat: createRoomChat({ historyLimit: limits.messageHistory, rateLimit: chatRateLimit, clock: wallTime }),
      queue: createVideoQueue(queueCapacity, undefined, wallTime)
    }
    rooms.set(room.id, room)
    return enterRoom(room, userId, username, expiresAt)
  }

  function joinRoom(roomId, userId, username, expiresAt) {
    const room = rooms.get(roomId)
    if (!room) return roomError("ROOM_NOT_FOUND", "This room does not exist or has closed.")
    if (room.removedGuests.get(userId) > wallTime()) return roomError("ROOM_BANNED", "You were removed from this room and cannot rejoin with this guest session.")
    if (room.participants.has(userId)) return restoreMember(room, userId)
    if (room.participants.size >= room.maxCapacity) {
      return roomError("ROOM_FULL", "This room is full. Try again after someone leaves.")
    }

    const invalidName = validateDisplayName(username, room)
    if (invalidName) return invalidName
    return enterRoom(room, userId, username, expiresAt)
  }

  function restoreMember(room, userId) {
    const member = room.participants.get(userId)
    const changed = member.connectionStatus !== "connected"
    member.connectionStatus = "connected"
    const chatMessages = assignVacantHost(room)
    return { room: snapshot(room), changed: changed || chatMessages.length > 0, chatMessages }
  }

  function resumeRoom(roomId, userId) {
    const room = rooms.get(roomId)
    if (!room) return roomError("ROOM_EXPIRED", "This room has expired or the server has restarted.")
    if (room.removedGuests.get(userId) > wallTime()) return roomError("ROOM_BANNED", "You were removed from this room and cannot rejoin with this guest session.")
    if (!room.participants.has(userId)) {
      return roomError("MEMBERSHIP_EXPIRED", "Your room session has expired. Return home to join again.")
    }
    return restoreMember(room, userId)
  }

  function roomIdForGuest(userId) {
    return roomByGuest.get(userId)
  }

  function markReconnecting(userId) {
    const room = rooms.get(roomByGuest.get(userId))
    const member = room?.participants.get(userId)
    if (!member || member.connectionStatus === "reconnecting") return null
    member.connectionStatus = "reconnecting"
    return snapshot(room)
  }

  function getMember(roomId, userId) {
    const room = rooms.get(roomId)
    const member = room?.participants.get(userId)
    return member ? memberView(room, member) : null
  }

  function setModerator(roomId, targetId, enabled) {
    const room = rooms.get(roomId)
    const member = room.participants.get(targetId)
    const role = enabled ? "moderator" : "participant"
    if (member.role === role) return { room: snapshot(room), chatMessages: [] }

    member.role = role
    return {
      room: snapshot(room),
      chatMessages: [room.chat.system(member.name + (enabled ? " was promoted to moderator." : " is now a participant."))]
    }
  }

  function getPlayback(roomId) {
    return { ...rooms.get(roomId).playback }
  }

  function updatePlayback(roomId, action, payload) {
    const room = rooms.get(roomId)
    const result = transitionPlayback(room.playback, action, payload, playbackTime())
    if (!result.ok) return result
    room.playback = result.state
    if (action === "change-video") {
      const removal = room.queue.removeVideo(result.state.videoId)
      if (removal) return { ...result, queue: removal.queue }
    }
    return result
  }

  function advanceQueue(roomId, action, payload) {
    const room = rooms.get(roomId)
    const { playback, queue } = room
    if (payload?.videoId !== playback.videoId || payload?.version !== playback.version) {
      return roomError("STALE_PLAYBACK", "Playback changed. Wait for the latest room state.")
    }

    const next = queue.first()
    if (action === "video-ended") {
      const ended = transitionPlayback(playback, action, payload, playbackTime())
      if (!ended.ok) return ended
      if (!next) {
        room.playback = ended.state
        return ended
      }
    } else {
      if (payload.queueVersion !== queue.version) {
        return roomError("STALE_QUEUE", "The queue changed. Review the order and try again.")
      }
      if (!next) return roomError("QUEUE_EMPTY", "Add a video to the queue before skipping.")
    }

    // No asynchronous work can interleave the version check, dequeue and playback update.
    return updatePlayback(roomId, "change-video", { videoId: next.videoId })
  }

  function addQueueVideo(roomId, videoId, userId) {
    const room = rooms.get(roomId)
    return room.queue.add(videoId, userId, room.playback.videoId)
  }

  function removeMember(roomId, targetId) {
    const room = rooms.get(roomId)
    const now = wallTime()
    for (const [id, expiresAt] of room.removedGuests) {
      if (expiresAt <= now) room.removedGuests.delete(id)
    }
    if (room.removedGuests.size >= limits.maxGuestSessions) {
      return roomError("ROOM_MODERATION_LIMIT", "This room has reached its removal limit. Try again later or close the room.")
    }
    room.removedGuests.set(targetId, room.participants.get(targetId).expiresAt)
    return leaveRoom(targetId, roomId, { removed: true })
  }

  function transferHost(roomId, targetId) {
    const room = rooms.get(roomId)
    const previousHost = room.participants.get(room.hostId)
    const successor = room.participants.get(targetId)
    room.hostId = targetId
    successor.role = "participant"
    return {
      room: snapshot(room),
      chatMessages: [room.chat.system(previousHost.name + " transferred hosting to " + successor.name + ".")]
    }
  }

  function getChatHistory(roomId) {
    return rooms.get(roomId).chat.history()
  }

  function sendChatMessage(roomId, actor, guest, payload) {
    return rooms.get(roomId).chat.send(actor, guest, payload)
  }

  function closeRoom(roomId) {
    const room = rooms.get(roomId)
    cancelInactivity(room)
    const memberIds = [...room.participants.keys()]
    for (const userId of memberIds) roomByGuest.delete(userId)
    rooms.delete(roomId)
    return memberIds
  }

  function dispose() {
    for (const room of rooms.values()) cancelInactivity(room)
    rooms.clear()
    roomByGuest.clear()
  }

  function expireIdleRoom(roomId) {
    const room = rooms.get(roomId)
    if (room?.idleUntil != null && room.idleUntil <= wallTime() && room.participants.size === 0) closeRoom(roomId)
  }

  function activeRoomCount() {
    let count = 0
    for (const room of rooms.values()) if (room.participants.size) count++
    return count
  }

  return {
    createRoom, joinRoom, resumeRoom, leaveRoom, roomIdForGuest, markReconnecting,
    getMember, setModerator, removeMember, transferHost, closeRoom, getPlayback, updatePlayback,
    advanceQueue, addQueueVideo,
    removeQueueVideo: (roomId, itemId) => rooms.get(roomId).queue.remove(itemId),
    moveQueueVideo: (roomId, itemId, toIndex, version) => rooms.get(roomId).queue.move(itemId, toIndex, version),
    getQueueItem: (roomId, itemId) => rooms.get(roomId).queue.find(itemId),
    getChatHistory, sendChatMessage, getSnapshot: roomId => snapshot(rooms.get(roomId)), expireIdleRoom, activeRoomCount, dispose
  }
}

module.exports = { createRoomManager, generateRoomCode }
