import { createElement, useRef, useState } from "react"
import { useNavigate } from "react-router"
import { LuArrowRight, LuLink, LuListVideo, LuMessagesSquare, LuPlus, LuRadio, LuRefreshCw, LuUsersRound } from "react-icons/lu"
import { getSavedUsername, normalizeRoomCode, requestRoom, roomPath, saveUsername, USERNAME_MAX_LENGTH } from "../roomRequests"
import { ActionLink, Brand, Button, Card, ConfirmDialog, Input, Notice } from "../components/ui"

const FEATURES = [
  { title: "In-sync playback", description: "Play, pause, and seek together, even if you join halfway through.", Icon: LuRefreshCw },
  { title: "Chat as you watch", description: "React, send emoji, and keep the conversation right beside the video.", Icon: LuMessagesSquare },
  { title: "A shared queue", description: "Add YouTube videos together and roll straight into the next one.", Icon: LuListVideo }
]

const STEPS = [
  { title: "Open a room", description: "Pick a display name and create a room, or join with a friend's code." },
  { title: "Send the invite", description: "Copy the invitation link and share it with everyone watching." },
  { title: "Press play", description: "Load a YouTube video. Playback stays in sync as you watch and chat." }
]

export default function Home() {
  const navigate = useNavigate()
  const [username, setUsername] = useState(getSavedUsername)
  const [roomName, setRoomName] = useState("")
  const [roomCode, setRoomCode] = useState("")
  const [error, setError] = useState(null)
  const [creating, setCreating] = useState(false)
  const [confirmEndingSession, setConfirmEndingSession] = useState(false)
  const [endingSession, setEndingSession] = useState(false)
  const [sessionFeedback, setSessionFeedback] = useState(null)
  const creationInFlight = useRef(false)
  const usernameField = useRef(null)

  function submittedUsername() {
    const name = username.trim()
    if (!name || name.length > USERNAME_MAX_LENGTH) {
      setError("Enter a username between 1 and 32 characters.")
      usernameField.current?.focus()
      return null
    }
    return name
  }

  async function createRoom(event) {
    event.preventDefault()
    if (creationInFlight.current) return
    const name = submittedUsername()
    if (!name) return

    creationInFlight.current = true
    setCreating(true)
    setError(null)
    const result = await requestRoom("create-room", { username: name, roomName })
    creationInFlight.current = false
    setCreating(false)

    if (!result.ok) {
      setError(result.error.message)
      return
    }

    saveUsername(name)
    navigate(roomPath(result.room.id))
  }

  function joinRoom(event) {
    event.preventDefault()
    if (creationInFlight.current) return
    const name = submittedUsername()
    if (!name) return
    const code = normalizeRoomCode(roomCode)
    if (!code) {
      setError("Enter a six-character room code using letters and numbers.")
      return
    }

    saveUsername(name)
    navigate(roomPath(code))
  }

  async function endGuestSession() {
    setConfirmEndingSession(false)
    setEndingSession(true)
    setSessionFeedback(null)
    const result = await requestRoom("revoke-guest-session", {})
    setEndingSession(false)
    setSessionFeedback(result.ok ? { message: "Guest session ended." } : { error: result.error.message })
  }

  return (
    <>
      <div className="bg-[radial-gradient(ellipse_at_top_right,_#231a3c_0%,_#0d0c14_65%)]">
        <section className="page-width grid items-center gap-8 pb-10 pt-10 sm:pb-14 sm:pt-16 lg:grid-cols-[.96fr_1.04fr] lg:gap-12 lg:pb-16 lg:pt-[4.5rem]">
          <div className="min-w-0">
            <p className="mb-5 flex items-center gap-2 text-sm font-semibold text-accent"><LuRadio aria-hidden="true" size={17} /> YouTube watch parties</p>
            <h1 className="text-[clamp(2.55rem,5.2vw,4.7rem)] font-bold leading-[1.02] tracking-[-.06em]">
              Watch together.<br /><span className="text-accent">From anywhere.</span>
            </h1>
            <p className="mt-6 max-w-[30rem] text-base leading-7 text-muted sm:text-lg">Get your friends in a room, share a video, and watch it in sync. Keep the chat and the next video right beside you.</p>
            <div className="mt-7 flex flex-wrap gap-2.5">
              <ActionLink href="#create-room" variant="primary" className="min-h-12 px-4">Create a room <LuArrowRight aria-hidden="true" /></ActionLink>
              <ActionLink href="#join-room" className="min-h-12 px-4">Join with a code</ActionLink>
            </div>
          </div>
          <div className="relative min-w-0 rounded-[1.35rem] border border-accent/25 bg-raised p-2 shadow-[0_18px_65px_#0b081d88]">
            <img src="/watch-together.webp" width="1440" height="901" alt="" fetchPriority="high" className="aspect-[16/10] w-full rounded-[1rem] object-cover" />
          </div>
        </section>
      </div>

      <div className="page-width space-y-14 pb-16 sm:space-y-20 sm:pb-20">
        <Card id="start" className="section-anchor p-4 sm:p-7" aria-labelledby="start-title">
          <div className="grid gap-4 border-b border-edge pb-5 sm:grid-cols-2 sm:items-end sm:gap-8">
            <div>
              <h2 id="start-title" className="text-2xl font-bold tracking-tight sm:text-3xl">Get the party started</h2>
              <p className="mt-1 text-sm text-muted">Choose a display name to create or join a room.</p>
            </div>
            <Input ref={usernameField} label="Username" name="username" autoComplete="nickname" placeholder="Your display name" value={username} maxLength={USERNAME_MAX_LENGTH} onChange={event => setUsername(event.target.value)} />
          </div>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <form id="create-room" className="section-anchor space-y-3 rounded-xl border border-edge bg-canvas/60 p-4 sm:p-5" onSubmit={createRoom}>
              <h3 className="flex items-center gap-2 font-semibold"><LuPlus aria-hidden="true" className="size-4 text-accent" /> Create a room</h3>
              <Input label="Room name (optional)" name="roomName" placeholder="Friday movie night" value={roomName} maxLength={60} onChange={event => setRoomName(event.target.value)} />
              <Button type="submit" variant="primary" busy={creating} className="w-full sm:w-auto">{creating ? "Creating room…" : "Create Room"}</Button>
            </form>
            <form id="join-room" className="section-anchor space-y-3 rounded-xl border border-edge bg-canvas/60 p-4 sm:p-5" onSubmit={joinRoom}>
              <h3 className="flex items-center gap-2 font-semibold"><LuUsersRound aria-hidden="true" className="size-4 text-accent" /> Join a friend</h3>
              <Input label="Room code" name="roomCode" placeholder="6-character code" autoComplete="off" autoCapitalize="characters" spellCheck={false} value={roomCode} onChange={event => setRoomCode(event.target.value.toUpperCase())} />
              <Button type="submit" disabled={creating} className="w-full sm:w-auto">Join Room <LuArrowRight aria-hidden="true" /></Button>
            </form>
          </div>
          {error && <div className="mt-4"><Notice>{error}</Notice></div>}
        </Card>

        <section id="features" className="section-anchor" aria-labelledby="features-title">
          <h2 id="features-title" className="mb-5 text-3xl font-bold tracking-tight sm:text-4xl">Built for watching together</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            {FEATURES.map(({ title, description, Icon }) => (
              <Card as="article" className="p-5 sm:p-6" key={title}>
                <span className="mb-4 grid size-10 place-items-center rounded-lg bg-[#30244d] text-accent">{createElement(Icon, { "aria-hidden": true, size: 19 })}</span>
                <h3 className="text-lg font-semibold">{title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted">{description}</p>
              </Card>
            ))}
          </div>
        </section>

        <section id="how-it-works" className="section-anchor" aria-labelledby="how-title">
          <h2 id="how-title" className="mb-5 text-3xl font-bold tracking-tight sm:text-4xl">How it works</h2>
          <ol className="grid gap-6 rounded-2xl border border-edge bg-[#15131f] p-5 sm:grid-cols-3 sm:gap-8 sm:p-7">
            {STEPS.map(({ title, description }, index) => (
              <li className="flex items-start gap-3" key={title}>
                <span className="grid size-7 shrink-0 place-items-center rounded-full border border-accent/35 bg-[#2a2142] text-xs font-bold text-accent">{index + 1}</span>
                <div><h3 className="font-semibold">{title}</h3><p className="mt-1 text-sm leading-6 text-muted">{description}</p></div>
              </li>
            ))}
          </ol>
        </section>
      </div>
      <footer className="border-t border-edge">
        <div className="page-width space-y-2 py-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <Brand />
            <div className="flex flex-wrap items-center gap-3">
              <a href="#start" className="inline-flex items-center gap-2 rounded text-sm font-medium text-muted hover:text-ink"><LuLink size={15} aria-hidden="true" /> Start or join a room</a>
              <Button variant="quiet" busy={endingSession} onClick={() => setConfirmEndingSession(true)}>End guest session</Button>
            </div>
          </div>
          {confirmEndingSession && (
            <ConfirmDialog title="End this guest session?" description="The current guest credential will stop working. Your next room will use a new guest session."
              action="End session now" onCancel={() => setConfirmEndingSession(false)} onConfirm={endGuestSession} />
          )}
          {sessionFeedback?.message && <p role="status" className="text-sm text-muted">{sessionFeedback.message}</p>}
          {sessionFeedback?.error && <Notice>{sessionFeedback.error}</Notice>}
        </div>
      </footer>
    </>
  )
}
