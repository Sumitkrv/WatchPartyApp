const { Server } = require("socket.io")
const nodeTimers = require("node:timers")
const { createYouTubeTitleLookup } = require("./youtubeMetadata")
const { registerSocketHandlers, updateRoster } = require("./socketHandler")
const { DEFAULT_RECONNECT_GRACE_MS } = require("./config")
const { appError, rateLimitError, storageBusyError, reply } = require("./appErrors")
const { isSocketEvent, readGuestToken } = require("./requestValidation")

const SESSION_SWEEP_INTERVAL_MS = 60_000

function createSocketServer(httpServer, sessions, policy, rateGuards, {
  allowedFrontendOrigins,
  disconnectGraceMs = DEFAULT_RECONNECT_GRACE_MS,
  limits,
  storage,
  rooms,
  counters,
  recordSocketResult,
  isDraining,
  timers = nodeTimers
} = {}) {
  const io = new Server(httpServer, {
    cors: { origin: allowedFrontendOrigins },
    maxHttpBufferSize: limits.socketPayloadBytes,
    connectTimeout: 10_000,
    allowRequest: async (request, callback) => {
      function deny(message) {
        counters.connectionsRejected++
        callback(message, false)
      }
      if (isDraining()) return deny("The server is restarting. Please try again.")
      if (!policy.originAllowed(request.headers.origin)) return deny("Browser origin is not allowed.")
      try {
        const retry = await rateGuards.connection(policy.clientAddress(request))
        if (retry) return deny("Too many connections. Try again later.")
        callback(null, true)
      } catch {
        deny("Shared storage is temporarily unavailable.")
      }
    }
  })

  io.engine.use((request, response, next) => {
    policy.applyHeaders(response)
    response.setHeader("Cache-Control", "no-store")
    if (!policy.originAllowed(request.headers.origin)) {
      counters.connectionsRejected++
      return next(new Error("Browser origin is not allowed."))
    }
    next()
  })

  const lookupTitle = createYouTubeTitleLookup()
  const activeSockets = new Map()
  const reconnecting = new Map()
  const sessionSweep = storage ? null : setInterval(sessions.pruneExpired, SESSION_SWEEP_INTERVAL_MS)
  sessionSweep?.unref()

  function cancelGrace(userId) {
    const reservation = reconnecting.get(userId)
    if (reservation) timers.clearTimeout(reservation.timer)
    reconnecting.delete(userId)
  }

  function releaseMembership(userId, roomId = rooms.roomIdForGuest(userId)) {
    const departure = rooms.leaveRoom(userId, roomId, { abandoned: true })
    if (departure?.remainingRoom) updateRoster(io, departure.remainingRoom, departure.chatMessages)
  }

  function startGrace(userId, expiresAt) {
    const roomId = rooms.roomIdForGuest(userId)
    if (!roomId || reconnecting.has(userId)) return

    const delay = Math.min(disconnectGraceMs, expiresAt - Date.now())
    if (delay <= 0) {
      releaseMembership(userId, roomId)
      return
    }

    const room = rooms.markReconnecting(userId)
    if (room) updateRoster(io, room)

    const reservation = { timer: null }
    reservation.timer = timers.setTimeout(() => {
      if (reconnecting.get(userId) !== reservation) return
      reconnecting.delete(userId)
      if (rooms.getMember(roomId, userId)?.connectionStatus === "reconnecting") {
        releaseMembership(userId, roomId)
      }
    }, delay)
    reservation.timer.unref?.()
    reconnecting.set(userId, reservation)
  }

  function rejectConnection(next, failure) {
    counters.connectionsRejected++
    const error = new Error(failure.error.message)
    error.data = failure.error
    next(error)
  }

  const invalidGuest = () => appError("INVALID_GUEST_SESSION", "A valid guest session is required.")
  const unavailable = () => appError("STORAGE_UNAVAILABLE", "Shared storage is temporarily unavailable. Please try again.")
  const restarting = () => appError("SERVER_DRAINING", "The server is restarting. Please try again.")

  io.use(async (socket, next) => {
    const token = readGuestToken(socket.handshake.auth)
    socket.handshake.auth = {}
    try {
      if (isDraining()) return rejectConnection(next, restarting())
      const retry = await rateGuards.authenticate(policy.clientAddress(socket.request))
      if (retry) return rejectConnection(next, rateLimitError(retry))
      const session = token && await sessions.authenticate(token)
      if (!session) return rejectConnection(next, invalidGuest())
      if (isDraining()) return rejectConnection(next, restarting())
      socket.data.guest = session
      if (storage) {
        const claim = await storage.claim(socket)
        if (claim.expired || claim.response?.error) return rejectConnection(next, invalidGuest())
        publishPresence(claim)
        if (claim.previousSocketId) {
          endRemoteSession(claim.previousSocketId, "replaced", "This guest session was opened in another tab or connection.")
        }
        if (isDraining()) {
          publishPresence(await storage.disconnect(socket))
          return rejectConnection(next, restarting())
        }
      }
      next()
    } catch (error) {
      rejectConnection(next, error.storageBusy ? storageBusyError() : unavailable())
    }
  })

  function dropTransport(id) {
    io.sockets.sockets.get(id)?.conn.close()
  }

  function endRemoteSession(id, reason, message) {
    io.to(id).emit("guest-session-ended", { reason, message })
    io.in(id).disconnectSockets(true)
  }

  io.on("watch-party:drop-transport", dropTransport)

  function publishPresence({ departure, roster, lostSocket, expired, audience }) {
    if (roster) updateRoster(io, roster, [], audience?.(roster.id))
    if (departure?.remainingRoom) updateRoster(io, departure.remainingRoom, departure.chatMessages, audience?.(departure.roomId))
    if (lostSocket && expired) endRemoteSession(lostSocket, "expired", "Your guest session has expired.")
    else if (lostSocket) {
      dropTransport(lostSocket)
      io.serverSideEmit("watch-party:drop-transport", lostSocket)
    }
  }

  function registerPacketGate(socket, checkSession) {
    let pending = Promise.resolve()
    let queued = 0
    socket.use((packet, next) => {
      const [event] = packet
      const acknowledge = packet.at(-1)
      if (queued >= 64 && event !== "revoke-guest-session") return reply(acknowledge, rateLimitError(1000))
      queued++
      pending = pending.then(async () => {
        try {
          if (!socket.connected || !checkSession(acknowledge)) return
          if (isDraining()) return reply(acknowledge, restarting())
          if (event !== "revoke-guest-session") {
            const limited = await rateGuards.socketEvent(event, socket.data.guest.userId, policy.clientAddress(socket.request))
            if (limited) return reply(acknowledge, limited)
          }
          if (!isSocketEvent(event)) return reply(acknowledge, appError("UNKNOWN_EVENT", "This room request is not supported."))
          next()
        } catch {
          reply(acknowledge, unavailable())
        } finally {
          queued--
        }
      })
    })
  }

  io.on("connection", socket => {
    counters.connectionsAccepted++
    const guest = socket.data.guest
    const { userId, expiresAt } = guest
    if (storage) {
      registerSocketHandlers(io, socket, null, {
        storage, lookupTitle, recordSocketResult,
        revokeSession: () => setImmediate(() => {
          if (socket.connected) endRemoteSession(socket.id, "revoked", "Your guest session ended.")
        })
      })
      registerPacketGate(socket, () => true)
      socket.on("disconnect", () => {
        counters.disconnects++
        void storage.disconnect(socket).then(publishPresence, () => {
          // The persisted lease still expires if the disconnect could not be stored.
        })
      })
      return
    }
    const previousSocket = activeSockets.get(userId)
    activeSockets.set(userId, socket)
    if (previousSocket) {
      previousSocket.emit("guest-session-ended", {
        reason: "replaced",
        message: "This guest session was opened in another tab or connection."
      })
      previousSocket.disconnect(true)
      startGrace(userId, expiresAt)
    }

    let endedReason
    function endSession(reason) {
      endedReason = reason
      sessions.revoke(guest)
      if (!socket.connected) return
      socket.emit("guest-session-ended", {
        reason, message: reason === "revoked" ? "Your guest session ended." : "Your guest session has expired."
      })
      socket.disconnect(true)
    }

    function revokeSession() {
      endedReason = "revoked"
      sessions.revoke(guest)
      // Queue the disconnect after the acknowledgement has been sent.
      setImmediate(() => endSession("revoked"))
    }

    registerSocketHandlers(io, socket, rooms, {
      activeSockets, cancelReconnectGrace: cancelGrace, lookupTitle, revokeSession, recordSocketResult,
      sessionIsActive: () => activeSockets.get(userId) === socket && sessions.isActive(guest)
    })
    const expiry = setTimeout(() => endSession("expired"), Math.max(0, expiresAt - Date.now()))
    expiry.unref()

    registerPacketGate(socket, acknowledge => {
      if (!sessions.isActive(guest)) {
        reply(acknowledge, invalidGuest())
        endSession(endedReason ?? "expired")
        return false
      }
      return true
    })

    socket.on("disconnect", reason => {
      counters.disconnects++
      clearTimeout(expiry)
      if (activeSockets.get(userId) !== socket) return
      activeSockets.delete(userId)

      if (reason === "server shutting down") return
      if (endedReason || !sessions.isActive(guest)) {
        cancelGrace(userId)
        releaseMembership(userId)
      } else {
        startGrace(userId, expiresAt)
      }
    })
  })

  let sweeping = false
  let renewing = false
  const sweep = storage && setInterval(async () => {
    if (sweeping) return
    sweeping = true
    try {
      await storage.sweep(publishPresence)
    } catch {
      // Persisted deadlines are retried on the next pass.
    } finally {
      sweeping = false
    }
  }, 500)
  const heartbeat = storage && setInterval(async () => {
    if (renewing) return
    renewing = true
    try {
      const lost = await storage.renew([...io.sockets.sockets.values()])
      lost.forEach(dropTransport)
    } catch {
      // Leases expire during outages. Guests can resume within their grace period.
    } finally {
      renewing = false
    }
  }, 5000)
  sweep?.unref?.()
  heartbeat?.unref?.()

  httpServer.once("close", () => {
    clearInterval(sessionSweep)
    clearInterval(sweep)
    clearInterval(heartbeat)
    for (const userId of reconnecting.keys()) cancelGrace(userId)
    activeSockets.clear()
    rooms?.dispose()
  })

  async function disconnectGuests() {
    if (!storage) return
    clearInterval(heartbeat)
    await Promise.allSettled([...io.sockets.sockets.values()].map(async socket => {
      publishPresence(await storage.disconnect(socket))
    }))
  }

  return { io, disconnectGuests }
}

module.exports = { createSocketServer }
