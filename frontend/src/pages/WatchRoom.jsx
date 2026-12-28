import { useCallback, useEffect, useRef, useState } from "react"
import { useNavigate, useParams } from "react-router"
import { LuArrowLeft, LuClapperboard, LuDoorOpen, LuUsersRound } from "react-icons/lu"
import { socket } from "../socket"
import {
  forgetRoom, getSavedUsername, hasRoomSession, leaveRoomSession, normalizeRoomCode,
  rememberRoom, requestRoom, saveUsername, USERNAME_MAX_LENGTH
} from "../roomRequests"
import { useYouTubePlayer } from "../youtube/useYouTubePlayer"
import RoomShare from "../components/RoomShare"
import RoomSidebar from "../components/RoomSidebar"
import VideoPlayer from "../components/VideoPlayer"
import { ActionLink, Button, Card, ConfirmDialog, Input, Notice, RoleBadge, Status } from "../components/ui"

const CLOCK_PROBE_INTERVAL_MS = 15000
const RETRYABLE_END_ERRORS = new Set([
  "REQUEST_TIMEOUT", "NOT_AT_VIDEO_END", "RATE_LIMITED", "STORAGE_BUSY", "STORAGE_UNAVAILABLE", "SERVER_DRAINING"
])
const EMPTY_MEMBERSHIP = { room: null, users: [], role: null, userId: null, connectionId: null }
const CONNECTION_LABELS = {
  connecting: "Connecting to the room…",
  connected: "Connected",
  reconnecting: "Reconnecting to the room…",
  disconnected: "Disconnected",
  failed: "Connection failed"
}

export default function WatchRoom() {
  const { roomId } = useParams()
  const code = normalizeRoomCode(roomId)

  if (!code) {
    return (
      <div className="page-width py-12">
        <Card className="mx-auto max-w-md space-y-4 p-5">
          <h1 className="text-2xl font-bold">Invalid invitation</h1>
          <Notice>This invitation needs a six-character room code using letters and numbers.</Notice>
          <ActionLink to="/"><LuArrowLeft aria-hidden="true" /> Back to Home</ActionLink>
        </Card>
      </div>
    )
  }

  return <RoomSession key={code} roomId={code} />
}

function RoomSession({ roomId }) {
  const navigate = useNavigate()
  const [username, setUsername] = useState(getSavedUsername)
  const [joinName, setJoinName] = useState(() => getSavedUsername().trim())
  const [{ room, users, role, userId, connectionId }, setMembership] = useState(EMPTY_MEMBERSHIP)
  const [queue, setQueue] = useState(null)
  const [recoveredMessages, setRecoveredMessages] = useState(null)
  const [error, setError] = useState(null)
  const [endedMessage, setEndedMessage] = useState(null)
  const [leaving, setLeaving] = useState(false)
  const [confirmation, setConfirmation] = useState(null)
  const [connection, setConnection] = useState(() => {
    if (socket.connected) return "connecting"
    return socket.active ? "reconnecting" : "disconnected"
  })
  const [retry, setRetry] = useState(0)
  const leavingRef = useRef(false)
  const leaveNeeded = useRef(false)
  const routeLifetime = useRef(null)
  const player = useYouTubePlayer(Boolean(room))
  const { applyPlayback, recordClock } = player
  const inRoom = connection === "connected" && Boolean(role) && !leaving
  const canReportEnd = inRoom && (role === "host" || role === "moderator")
  const { videoId, version, endedDuration } = player.view

  useEffect(() => {
    const lifetime = {}
    routeLifetime.current = lifetime

    return () => {
      // StrictMode immediately installs a new lifetime during its cleanup cycle.
      queueMicrotask(() => {
        if (routeLifetime.current === lifetime && leaveNeeded.current) {
          void leaveRoomSession(roomId)
        }
      })
    }
  }, [roomId])

  useEffect(() => {
    let active = true
    let membershipEnded = false
    let requestNumber = 0
    let latestRoster
    let rosterVersion = -1
    let recoveryTimer
    let joinedSocketId

    async function recoverRoom() {
      if (!active || membershipEnded || leavingRef.current || !socket.connected || socket.id !== joinedSocketId) return
      const request = requestNumber
      const result = await requestRoom("get-room-state", { roomId })
      if (!active || request !== requestNumber || !socket.connected || socket.id !== joinedSocketId) return
      if (!result.ok) {
        if (["NOT_IN_ROOM", "INVALID_GUEST_SESSION"].includes(result.error.code)) endMembership("You are no longer connected to this room.")
        return
      }
      handleParticipants(result.room.participants, roomId, result.room.rosterVersion)
      handlePlayback(result.room.playback, roomId, result.room.queue)
      setRecoveredMessages(result.messages)
    }

    async function joinRoom() {
      const resuming = hasRoomSession(roomId)
      if ((!joinName && !resuming) || leavingRef.current || membershipEnded || !socket.connected) return
      const request = ++requestNumber
      latestRoster = undefined
      leaveNeeded.current = true
      const result = resuming
        ? await requestRoom("resume-room", { roomId })
        : await requestRoom("join-room", { roomId, username: joinName })
      if (!active || request !== requestNumber || leavingRef.current || !socket.connected) return

      if (!result.ok) {
        if (["REQUEST_TIMEOUT", "RATE_LIMITED", "INTERNAL_ERROR", "INVALID_RESPONSE", "STORAGE_BUSY", "STORAGE_UNAVAILABLE", "SERVER_DRAINING", "LEASE_LOST"].includes(result.error.code)) {
          setConnection("failed")
          setError(result.error.message)
          return
        }
        if (resuming || result.error.code === "ROOM_NOT_FOUND") {
          endMembership(result.error.message)
          return
        }
        leaveNeeded.current = false
        setMembership(EMPTY_MEMBERSHIP)
        setError(result.error.message)
        setJoinName("")
        return
      }

      const snapshotVersion = result.room.rosterVersion
      const users = latestRoster && (snapshotVersion === undefined || rosterVersion >= snapshotVersion)
        ? latestRoster : result.room.participants
      if (snapshotVersion !== undefined) rosterVersion = Math.max(rosterVersion, snapshotVersion)
      const role = users.find(user => user.id === result.userId)?.role ?? null
      rememberRoom(roomId)
      applyPlayback(result.room.playback, resuming)
      handleQueue(result.room.queue, roomId)
      setMembership({ room: result.room, users, role, userId: result.userId, connectionId: socket.id })
      setConnection("connected")
      setError(null)
      joinedSocketId = socket.id
      window.clearInterval(recoveryTimer)
      if (snapshotVersion !== undefined) recoveryTimer = window.setInterval(recoverRoom, CLOCK_PROBE_INTERVAL_MS)
    }

    function handleConnect() {
      if (!joinName && !hasRoomSession(roomId)) return
      setConnection(hasRoomSession(roomId) ? "reconnecting" : "connecting")
      void joinRoom()
    }

    function handleParticipants(users, sourceRoomId, version) {
      if (sourceRoomId !== roomId || !Array.isArray(users)) return
      if (version !== undefined) {
        if (version < rosterVersion) return
        rosterVersion = version
      }
      latestRoster = users
      setMembership(previous => {
        const me = users.find(user => user.id === previous.userId)
        return { ...previous, users, role: me?.role ?? null }
      })
    }

    function handleQueue(next, sourceRoomId) {
      if (sourceRoomId !== roomId || !next) return
      setQueue(previous => !previous || next.version > previous.version ? next : previous)
    }

    function handlePlayback(state, sourceRoomId, updatedQueue) {
      if (sourceRoomId !== roomId) return
      applyPlayback(state)
      handleQueue(updatedQueue, sourceRoomId)
    }

    function endMembership(message) {
      if (membershipEnded) return
      membershipEnded = true
      requestNumber++
      window.clearInterval(recoveryTimer)
      leaveNeeded.current = false
      forgetRoom(roomId)
      setMembership(EMPTY_MEMBERSHIP)
      setJoinName("")
      setEndedMessage(message)
    }

    function handleRoomEnded(payload) {
      if (payload?.roomId === roomId) endMembership(payload.message)
    }

    function handleGuestSessionEnded(payload) {
      setConnection("disconnected")
      endMembership(payload.message)
    }

    function handleDisconnect(reason) {
      window.clearInterval(recoveryTimer)
      if (reason === "io server disconnect") {
        setConnection("disconnected")
        endMembership("This guest connection ended. Return home to reconnect.")
        return
      }
      requestNumber++
      setConnection(socket.active ? "reconnecting" : "disconnected")
    }

    function handleConnectionError(error) {
      if (error?.data?.code === "RATE_LIMITED") {
        setError("Too many connection attempts. Wait a moment and try again.")
        setConnection("failed")
        return
      }
      if (socket.active) setConnection("reconnecting")
      else handleReconnectFailed()
    }

    function handleReconnectFailed() {
      setConnection("failed")
      setError("Couldn't reach the room server. Check your connection and try again in a moment.")
    }

    socket.on("participants", handleParticipants)
    socket.on("playback-state", handlePlayback)
    socket.on("queue-state", handleQueue)
    socket.on("room-ended", handleRoomEnded)
    socket.on("guest-session-ended", handleGuestSessionEnded)
    socket.on("connect", handleConnect)
    socket.on("connect_error", handleConnectionError)
    socket.on("disconnect", handleDisconnect)
    socket.io.on("reconnect_failed", handleReconnectFailed)

    if (socket.connected) void joinRoom()
    else if ((joinName || hasRoomSession(roomId)) && !socket.active) socket.connect()

    return () => {
      active = false
      window.clearInterval(recoveryTimer)
      socket.off("participants", handleParticipants)
      socket.off("playback-state", handlePlayback)
      socket.off("queue-state", handleQueue)
      socket.off("room-ended", handleRoomEnded)
      socket.off("guest-session-ended", handleGuestSessionEnded)
      socket.off("connect", handleConnect)
      socket.off("connect_error", handleConnectionError)
      socket.off("disconnect", handleDisconnect)
      socket.io.off("reconnect_failed", handleReconnectFailed)
    }
  }, [roomId, joinName, applyPlayback, retry])

  useEffect(() => {
    if (!canReportEnd || !endedDuration) return
    let active = true
    let retryTimer

    async function reportEnd() {
      if (!active || !socket.connected || leavingRef.current) return
      const result = await requestRoom("video-ended", { roomId, videoId, version, duration: endedDuration })
      if (active && !result.ok && RETRYABLE_END_ERRORS.has(result.error.code)) {
        retryTimer = window.setTimeout(reportEnd, Math.max(1000, result.error.retryAfterMs ?? 0))
      }
    }

    void reportEnd()
    return () => {
      active = false
      window.clearTimeout(retryTimer)
    }
  }, [canReportEnd, endedDuration, videoId, version, roomId])

  useEffect(() => {
    if (!inRoom) return
    let active = true

    async function probeClock() {
      if (!socket.connected) return
      const sentAt = performance.now()
      const result = await requestRoom("playback-clock", {})
      if (active && result.ok) recordClock(sentAt, performance.now(), result.serverTime)
    }

    void probeClock()
    const timer = window.setInterval(probeClock, CLOCK_PROBE_INTERVAL_MS)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [inRoom, recordClock])

  function acceptInvitation(event) {
    event.preventDefault()
    const name = username.trim()
    if (!name || name.length > USERNAME_MAX_LENGTH) {
      setError("Enter a username between 1 and 32 characters.")
      return
    }

    saveUsername(name)
    setError(null)
    setConnection(socket.connected || !socket.active ? "connecting" : "reconnecting")
    setJoinName(name)
  }

  async function leaveRoom() {
    if (leavingRef.current) return
    leavingRef.current = true
    setLeaving(true)
    setError(null)

    const result = await leaveRoomSession(roomId)
    if (!result.ok) {
      setError(result.error.message)
      setLeaving(false)
      leavingRef.current = false
      return
    }

    leaveNeeded.current = false
    navigate("/", { replace: true })
  }

  const requestAction = useCallback(async (event, payload) => {
    if (!inRoom || !socket.connected || leavingRef.current) return
    setError(null)
    const result = await requestRoom(event, { roomId, ...payload })
    if (!result.ok) setError(result.error.message)
  }, [inRoom, roomId])

  const syncNow = useCallback(async () => {
    if (!inRoom || !socket.connected) return
    setError(null)
    const result = await requestRoom("get-playback-state", { roomId })
    if (result.ok) applyPlayback(result.state, true)
    else setError(result.error.message)
  }, [applyPlayback, inRoom, roomId])

  function retryConnection() {
    setError(null)
    setConnection(hasRoomSession(roomId) ? "reconnecting" : "connecting")
    if (!socket.connected) socket.connect()
    setRetry(value => value + 1)
  }

  const showRetry = connection === "failed" || connection === "disconnected"
  const waiting = connection === "connecting" || connection === "reconnecting"
  const connectionMessage = (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Status announce tone={connection === "connected" ? "connected" : waiting ? "waiting" : "error"}>{CONNECTION_LABELS[connection]}</Status>
      {showRetry && (
        <Button variant="primary" onClick={retryConnection}>Retry connection</Button>
      )}
    </div>
  )

  if (!room) {
    return (
      <div className="page-width py-12 sm:py-20">
        <Card className="mx-auto max-w-md space-y-4 p-5 sm:p-7">
          <LuClapperboard aria-hidden="true" className="size-6 text-accent" />
          <h1 className="text-2xl font-bold">Join room {roomId}</h1>
          {(endedMessage || error) && <Notice>{endedMessage || error}</Notice>}
          {!endedMessage && (joinName || hasRoomSession(roomId) ? (
            <>
              {connectionMessage}
              {waiting && <div aria-hidden="true" className="space-y-2"><span className="skeleton h-3 w-2/3" /><span className="skeleton h-3 w-1/2" /></div>}
            </>
          ) : (
            <form className="space-y-3" onSubmit={acceptInvitation}>
              <Input label="Username" name="username" autoComplete="nickname" placeholder="Your display name" value={username} maxLength={USERNAME_MAX_LENGTH} onChange={event => setUsername(event.target.value)} />
              <Button type="submit" variant="primary">Join Room</Button>
            </form>
          ))}
          <ActionLink to="/" variant="quiet" className="-ml-2"><LuArrowLeft aria-hidden="true" /> Back to Home</ActionLink>
        </Card>
      </div>
    )
  }

  return (
    <div className="room-width space-y-4 py-5 sm:space-y-5 sm:py-7">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-x-5 gap-y-3">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-bold tracking-tight sm:text-4xl">{room.name}</h1>
          <div className="mt-2.5 flex flex-wrap items-center gap-2.5 text-xs text-muted">
            <p>Room code <strong className="ml-1 rounded-md bg-raised px-1.5 py-1 font-mono tracking-wider text-ink">{roomId}</strong></p>
            <p className="flex items-center gap-1.5"><LuUsersRound aria-hidden="true" className="size-4" /> {users.length} {users.length === 1 ? "participant" : "participants"}</p>
            {role && <div className="flex items-center gap-1.5"><span className="sr-only">Your role</span><RoleBadge role={role} /></div>}
            {connectionMessage}
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-start gap-2">
          <RoomShare roomId={room.id} />
          <Button disabled={leaving} busy={leaving} onClick={() => setConfirmation("leave")}><LuDoorOpen aria-hidden="true" /> {leaving ? "Leaving…" : "Leave Room"}</Button>
          {role === "host" && <Button variant="quiet" className="text-rose-200" disabled={!inRoom} onClick={() => setConfirmation("close")}>Close Room</Button>}
        </div>
      </header>
      {error && <Notice>{error}</Notice>}
      {confirmation && (
        <ConfirmDialog
          title={confirmation === "close" ? "Close this room?" : "Leave this room?"}
          description={confirmation === "close" ? "Everyone will be disconnected, and the queue and chat for this room will be removed." : role === "host" ? "Your seat will be released. An eligible connected guest can take over as host." : "Your seat will be released. You can use the invitation again while the room is open."}
          action={confirmation === "close" ? "Close room for everyone" : "Leave room now"}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            const close = confirmation === "close"
            setConfirmation(null)
            if (close) void requestAction("close-room")
            else void leaveRoom()
          }}
        />
      )}
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(310px,24rem)] lg:gap-5">
        <VideoPlayer player={player} role={role} controlsEnabled={inRoom} onAction={requestAction} onSync={syncNow} />
        <RoomSidebar
          roomId={roomId} userId={userId} users={users} role={role} connected={inRoom} connectionId={connectionId} queue={queue}
          chatHistoryLimit={room.chatHistoryLimit}
          recoveredMessages={recoveredMessages}
          playback={{ videoId, playbackVersion: version, isPlaying: player.view.isPlaying, videoError: player.error }}
          onModerate={requestAction}
        />
      </div>
    </div>
  )
}
