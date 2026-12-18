const { authorizeRoomAction } = require("./roomPermissions")
const { appError, storageBusyError, internalError, reply } = require("./appErrors")
const { validateSocketPayload } = require("./requestValidation")
const { serverTime } = require("./playbackService")

const ROOM_PREFIX = "watch-party:"

function roomTransport(io, roomId, audience) {
  return io.to(audience === undefined ? ROOM_PREFIX + roomId : audience.length ? audience : "watch-party:no-audience")
}

function updateRoster(io, room, chatMessages = [], audience) {
  const transport = roomTransport(io, room.id, audience)
  if (room.rosterVersion === undefined) transport.emit("participants", room.participants, room.id)
  else transport.emit("participants", room.participants, room.id, room.rosterVersion)
  for (const message of chatMessages) transport.emit("chat-message", message, room.id)
}

function registerSocketHandlers(io, socket, rooms, {
  activeSockets, cancelReconnectGrace, lookupTitle, revokeSession, sessionIsActive, storage, recordSocketResult
}) {
  const guest = socket.data.guest
  const { userId, expiresAt } = guest
  const invalidSession = () => appError("INVALID_GUEST_SESSION", "A valid guest session is required.")
  let pending = Promise.resolve()
  let queued = 0

  function run(event, payload, work) {
    if (storage) return storage.run(socket, event, payload, work)
    if (!sessionIsActive()) return { response: invalidSession() }
    return work({
      rooms, guest, now: serverTime(),
      ownerFor: id => activeSockets?.get(id)?.id
    })
  }

  function unsubscribe(socketId, departure, audience) {
    if (!departure) return
    if (socketId === socket.id) socket.leave(ROOM_PREFIX + departure.roomId)
    else if (socketId) io.in(socketId).socketsLeave(ROOM_PREFIX + departure.roomId)
    if (departure.remainingRoom) updateRoster(io, departure.remainingRoom, departure.chatMessages, audience?.(departure.roomId))
  }

  function register(event, handler, { requireAck = false, protect = false, finish } = {}) {
    socket.on(event, (...args) => {
      const acknowledge = typeof args.at(-1) === "function" ? args.pop() : undefined
      if (requireAck && !acknowledge) return
      if (queued >= 64 && event !== "revoke-guest-session") {
        return reply(acknowledge, appError("RATE_LIMITED", "Too many pending room requests. Please try again."))
      }
      queued++
      pending = pending.then(async () => {
        try {
          if (socket.connected === false) return
          await dispatch(args, acknowledge)
        } finally {
          queued--
        }
      })
    })

    async function dispatch(args, acknowledge) {
      function respond(result) {
        recordSocketResult?.(event, result)
        reply(acknowledge, result)
      }
      try {
        if (args.length !== 1) return respond(appError("INVALID_PAYLOAD", "Send one request object."))
        const validated = validateSocketPayload(event, args[0])
        if (!validated.ok) return respond(validated)
        const payload = validated.payload
        const execute = () => run(event, payload, context => {
          let actor
          if (protect) {
            const authorization = authorizeRoomAction(context.rooms, {
              roomId: payload.roomId, userId, action: event, targetId: payload.targetId,
              subscribed: socket.rooms.has(ROOM_PREFIX + payload.roomId)
            })
            if (!authorization.ok) return { response: authorization }
            actor = authorization.actor
          }
          const effects = { before: [], after: [] }
          const response = handler(context, payload, effects, actor) ?? { ok: true, roomId: payload.roomId }
          return { response, effects }
        })

        const { response, effects, departure, audience } = await execute()
        if (departure?.remainingRoom) updateRoster(io, departure.remainingRoom, departure.chatMessages, audience?.(departure.roomId))
        for (const effect of effects?.before ?? []) await effect()
        const result = finish && response.ok ? await finish(response, execute) : response
        respond(result)
        for (const effect of effects?.after ?? []) effect()
        if (result.error?.code === "LEASE_LOST") socket.conn.close()
        if (result.error?.code === "SESSION_REPLACED") {
          socket.emit("guest-session-ended", { reason: "replaced", message: result.error.message })
          socket.disconnect(true)
        }
      } catch (error) {
        if (error.storageBusy) return respond(storageBusyError())
        respond(error.storageUnavailable
          ? appError("STORAGE_UNAVAILABLE", "Shared storage is temporarily unavailable. Please try again.")
          : internalError(event))
      }
    }
  }

  function confirmMembership(result, effects, audience) {
    if (result.error) return result
    const { room, previous, changed, chatMessages } = result
    effects.before.push(async () => {
      unsubscribe(socket.id, previous, audience)
      if (socket.connected === false) return
      await socket.join(ROOM_PREFIX + room.id)
      cancelReconnectGrace?.(userId)
    })
    if (changed) effects.after.push(() => updateRoster(io, room, chatMessages, audience?.(room.id)))
    return { ok: true, room, userId }
  }

  register("create-room", ({ rooms: state, audience }, { username, roomName }, effects) =>
    confirmMembership(state.createRoom(userId, username, roomName || username + "'s room", expiresAt), effects, audience), { requireAck: true })
  register("join-room", ({ rooms: state, audience }, { roomId, username }, effects) =>
    confirmMembership(state.joinRoom(roomId, userId, username, expiresAt), effects, audience), { requireAck: true })
  register("resume-room", ({ rooms: state, audience }, { roomId }, effects) =>
    confirmMembership(state.resumeRoom(roomId, userId), effects, audience), { requireAck: true })

  register("leave-room", ({ rooms: state, audience }, { roomId }, effects) => {
    // Reconnect recovery can release its own reservation before joining the transport room.
    const auth = authorizeRoomAction(state, { roomId, userId, subscribed: true, action: "leave-room" })
    if (!auth.ok && auth.error.code !== "NOT_IN_ROOM") return auth
    if (auth.ok) {
      const departure = state.leaveRoom(userId, roomId)
      effects.before.push(() => {
        unsubscribe(socket.id, departure, audience)
        cancelReconnectGrace?.(userId)
      })
    }
    return { ok: true, roomId }
  }, { requireAck: true })

  function publishPlayback(roomId, result, effects, audience) {
    if (!result.ok) return result
    effects.before.push(() => {
      const transport = roomTransport(io, roomId, audience?.(roomId))
      if (result.queue) transport.emit("playback-state", result.state, roomId, result.queue)
      else transport.emit("playback-state", result.state, roomId)
    })
    return { ...result, roomId }
  }

  for (const event of ["play", "pause", "seek", "change-video", "set-playback-rate"]) {
    register(event, ({ rooms: state, audience }, payload, effects) =>
      publishPlayback(payload.roomId, state.updatePlayback(payload.roomId, event, payload), effects, audience), { protect: true })
  }
  for (const event of ["skip-video", "video-ended"]) {
    register(event, ({ rooms: state, audience }, payload, effects) =>
      publishPlayback(payload.roomId, state.advanceQueue(payload.roomId, event, payload), effects, audience), { protect: true })
  }

  function publishQueue(roomId, result, effects, audience) {
    if (!result.ok) return result
    if (result.changed) effects.before.push(() => roomTransport(io, roomId, audience?.(roomId)).emit("queue-state", result.queue, roomId))
    return { ok: true, roomId, queue: result.queue }
  }

  register("add-queue-video", ({ rooms: state, audience }, { roomId, videoId }, effects) =>
    publishQueue(roomId, state.addQueueVideo(roomId, videoId, userId), effects, audience), { protect: true })
  register("remove-queue-video", ({ rooms: state, audience }, { roomId, itemId }, effects) =>
    publishQueue(roomId, state.removeQueueVideo(roomId, itemId), effects, audience), { protect: true })
  register("move-queue-video", ({ rooms: state, audience }, { roomId, itemId, toIndex, queueVersion }, effects) =>
    publishQueue(roomId, state.moveQueueVideo(roomId, itemId, toIndex, queueVersion), effects, audience), { protect: true })
  register("get-queue-video-title", ({ rooms: state }, { roomId, itemId }) => {
    const item = state.getQueueItem(roomId, itemId)
    if (!item) return appError("QUEUE_ITEM_NOT_FOUND", "That video is no longer in the queue.")
    return { ok: true, roomId, itemId, videoId: item.videoId }
  }, {
    protect: true,
    async finish({ roomId, itemId, videoId }, execute) {
      const title = await lookupTitle(videoId)
      const { response } = await execute()
      return response.ok ? { ok: true, roomId, itemId, title } : response
    }
  })

  register("get-playback-state", ({ rooms: state }, { roomId }) =>
    ({ ok: true, roomId, state: state.getPlayback(roomId) }), { protect: true })
  register("get-room-state", ({ rooms: state }, { roomId }) =>
    ({ ok: true, room: state.getSnapshot(roomId), messages: state.getChatHistory(roomId) }), { protect: true })
  register("get-chat-history", ({ rooms: state }, { roomId }) =>
    ({ ok: true, roomId, messages: state.getChatHistory(roomId) }), { protect: true })
  register("send-chat-message", ({ rooms: state, guest: author, audience }, payload, effects, actor) => {
    const { roomId } = payload
    const result = state.sendChatMessage(roomId, actor, author, payload)
    if (!result.ok) return result
    if (!result.duplicate) effects.before.push(() => roomTransport(io, roomId, audience?.(roomId)).emit("chat-message", result.message, roomId))
    return { ...result, roomId }
  }, { protect: true })

  register("playback-clock", ({ now }) => ({ ok: true, serverTime: now }))
  register("revoke-guest-session", (_context, _payload, effects) => {
    if (storage) effects.after.push(revokeSession)
    else revokeSession()
    return { ok: true }
  })

  register("set-moderator", ({ rooms: state, audience }, { roomId, targetId, enabled }, effects) => {
    const { room, chatMessages } = state.setModerator(roomId, targetId, enabled)
    effects.before.push(() => updateRoster(io, room, chatMessages, audience?.(roomId)))
  }, { protect: true })

  register("remove-member", ({ rooms: state, ownerFor, audience }, { roomId, targetId }, effects) => {
    const departure = state.removeMember(roomId, targetId)
    if (departure?.error) return departure
    const target = ownerFor(targetId)
    effects.before.push(() => {
      cancelReconnectGrace?.(targetId)
      unsubscribe(target, departure, audience)
      if (target) io.to(target).emit("room-ended", { roomId, reason: "removed", message: "You were removed from this room." })
    })
  }, { protect: true })

  register("transfer-host", ({ rooms: state, audience }, { roomId, targetId }, effects) => {
    const { room, chatMessages } = state.transferHost(roomId, targetId)
    effects.before.push(() => updateRoster(io, room, chatMessages, audience?.(roomId)))
  }, { protect: true })

  register("close-room", ({ rooms: state, ownerFor }, { roomId }, effects) => {
    for (const memberId of state.closeRoom(roomId)) {
      const target = ownerFor(memberId)
      effects.before.push(() => {
        cancelReconnectGrace?.(memberId)
        if (!target) return
        io.in(target).socketsLeave(ROOM_PREFIX + roomId)
        io.to(target).emit("room-ended", { roomId, reason: "closed", message: "The host closed this room." })
      })
    }
  }, { protect: true })
}

module.exports = { registerSocketHandlers, updateRoster }
