// @vitest-environment jsdom
import { act, StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { MemoryRouter } from "react-router"
import App from "../src/App"
import { leaveRoomSession, rememberRoom } from "../src/roomRequests"

const socket = vi.hoisted(() => ({
  connected: true,
  id: "socket-1",
  active: true,
  connect: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  emit: vi.fn(),
  emitWithAck: vi.fn(),
  timeout: vi.fn(),
  volatile: { timeout: vi.fn() },
  io: { on: vi.fn(), off: vi.fn() },
  disconnect: vi.fn()
}))

vi.mock("../src/socket", () => ({ socket }))

const EVENTS = ["participants", "playback-state", "queue-state", "room-ended", "guest-session-ended", "connect", "connect_error", "disconnect"]
const flushPendingLeave = socket.on.mock.calls.find(([event]) => event === "connect")[1]
const ROOM_ID = "PARTY2"
const GUEST_ID = "guest-1"
const FIRST_VIDEO = "dQw4w9WgXcQ"
const NEXT_VIDEO = "a_B-cD3EfG4"
const SERVER_EPOCH = 1_700_000_000_000

let listeners
let joinedWithListeners
let players
let container
let root
let roomName
let managerListeners
let initialQueue

class MockPlayer {
  constructor(mountPoint, { events }) {
    this.events = events
    this.iframe = document.createElement("iframe")
    mountPoint.replaceWith(this.iframe)
    this.destroy = vi.fn(() => this.iframe.remove())
    this.videoId = ""
    this.phase = -1
    this.position = 0
    this.rate = 1
    this.playVideo = vi.fn(() => { this.phase = 1 })
    this.pauseVideo = vi.fn(() => { this.phase = 2 })
    this.seekTo = vi.fn(seconds => { this.position = seconds })
    this.cueVideoById = vi.fn((videoId, seconds) => {
      this.videoId = videoId
      this.position = seconds
      this.phase = 5
      this.rate = 1
    })
    this.setPlaybackRate = vi.fn(rate => { this.rate = rate })
    players.push(this)
  }

  getVideoUrl() { return this.videoId && "https://youtu.be/" + this.videoId }
  getPlayerState() { return this.phase }
  getCurrentTime() { return this.position }
  getDuration() { return 120 }
  getPlaybackRate() { return this.rate }
  getAvailablePlaybackRates() { return [0.5, 1, 1.5, 2] }

  ready() {
    this.events.onReady({ target: this })
  }
}

function receive(event, ...args) {
  for (const listener of [...listeners.get(event)]) listener(...args)
}

function snapshot(changes = {}) {
  return { videoId: FIRST_VIDEO, isPlaying: false, currentTime: 0, updatedAt: SERVER_EPOCH, playbackRate: 1, version: 0, ...changes }
}

function playback(changes, roomId = ROOM_ID) {
  receive("playback-state", snapshot(changes), roomId)
}

async function mount(path = "/room/" + ROOM_ID) {
  root = createRoot(container)
  await act(async () => {
    root.render(
      <StrictMode>
        <MemoryRouter initialEntries={[path]}><App /></MemoryRouter>
      </StrictMode>
    )
  })
  return players.at(-1)
}

function unmount() {
  act(() => root.unmount())
  root = null
}

function fillInput(input, value) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
  act(() => {
    setValue.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

function submitVideo(value) {
  const input = container.querySelector('input[aria-label="YouTube link or video ID"]')
  fillInput(input, value)
  act(() => {
    input.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  })
}

function button(text) {
  return [...container.querySelectorAll("button")].find(node => node.textContent.trim() === text)
}

function openTab(label) {
  act(() => button(label).click())
}

test("keyboard tab switching keeps the player mounted and chat tracks unread messages in the background", async () => {
  const player = await mount()
  const iframe = container.querySelector("iframe")
  const chat = button("Chat")
  chat.focus()
  act(() => chat.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })))
  const participants = button("Participants")
  expect(document.activeElement).toBe(participants)
  expect(participants.getAttribute("aria-selected")).toBe("true")
  expect(container.querySelector('section[aria-label="Room chat"]').closest('[role="tabpanel"]').hidden).toBe(true)

  await act(async () => receive("chat-message", {
    id: "one", sequence: 1, senderId: "other", username: "Guest", role: "participant",
    type: "message", content: "See you at the movies", timestamp: SERVER_EPOCH
  }, ROOM_ID))
  expect(chat.getAttribute("aria-label")).toBe("Chat, 1 unread")
  act(() => participants.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true })))
  expect(document.activeElement).toBe(button("Queue"))
  act(() => chat.click())
  expect(container.querySelector('ol[aria-label="Messages"]').textContent).toContain("See you at the movies")
  expect(container.querySelector("iframe")).toBe(iframe)
  expect(players).toEqual([player])
  expect(listeners.get("chat-message")).toHaveLength(1)
})

test("close confirmation receives focus, cancels with Escape, and keeps the room open until confirmed", async () => {
  await mount()
  const trigger = button("Close Room")
  trigger.focus()
  await act(async () => trigger.click())
  const cancel = button("Cancel")
  expect(document.activeElement).toBe(cancel)
  expect(socket.emitWithAck).not.toHaveBeenCalledWith("close-room", expect.anything())
  act(() => cancel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
  expect(container.querySelector("dialog")).toBeNull()
  expect(document.activeElement).toBe(trigger)

  await act(async () => trigger.click())
  await act(async () => button("Close room for everyone").click())
  expect(socket.emitWithAck).toHaveBeenCalledWith("close-room", { roomId: ROOM_ID })
})

test("ending a guest session requires confirmation and uses the authenticated socket", async () => {
  await mount("/")
  await act(async () => button("End guest session").click())
  expect(socket.emitWithAck).not.toHaveBeenCalledWith("revoke-guest-session", expect.anything())
  await act(async () => button("End session now").click())
  expect(socket.emitWithAck).toHaveBeenCalledWith("revoke-guest-session", {})
  expect(container.querySelector('[role="status"]').textContent).toBe("Guest session ended.")
})

test("internal acknowledgements show a fixed safe message rather than backend diagnostics", async () => {
  await mount()
  socket.emitWithAck.mockResolvedValueOnce({
    ok: false, error: { code: "INTERNAL_ERROR", message: "Private test diagnostic", stack: "Private stack" }
  })
  await act(async () => button("Play").click())
  const alert = container.querySelector('[role="alert"]')
  expect(alert.textContent).toBe("The server could not complete the request. Try again.")
  expect(container.textContent).not.toContain("Private test diagnostic")
})

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  window.YT = { Player: MockPlayer, PlayerState: { PLAYING: 1 } }
  localStorage.setItem("username", "Host")

  listeners = new Map([...EVENTS, "chat-message"].map(event => [event, []]))
  managerListeners = new Map()
  joinedWithListeners = []
  players = []
  roomName = "Friday films"
  initialQueue = { version: 0, capacity: 20, items: [] }
  container = document.createElement("div")
  document.body.append(container)

  vi.clearAllMocks()
  socket.connected = true
  socket.active = true
  socket.io.on.mockImplementation((event, callback) => managerListeners.set(event, callback))
  socket.io.off.mockImplementation(event => managerListeners.delete(event))
  socket.on.mockImplementation((event, callback) => listeners.get(event).push(callback))
  socket.off.mockImplementation((event, callback) => {
    const handlers = listeners.get(event)
    const index = handlers.indexOf(callback)
    if (index >= 0) handlers.splice(index, 1)
  })
  socket.timeout.mockReturnValue(socket)
  socket.volatile.timeout.mockReturnValue(socket)
  socket.emitWithAck.mockImplementation(async (event, payload) => {
    if (event === "playback-clock") return { ok: true, serverTime: SERVER_EPOCH + performance.now() }
    if (event === "get-chat-history") return { ok: true, roomId: payload.roomId, messages: [] }
    if (!["join-room", "resume-room", "create-room"].includes(event)) return { ok: true, roomId: payload.roomId }
    if (event === "create-room" && payload.roomName) roomName = payload.roomName
    if (event === "join-room" || event === "resume-room") {
      joinedWithListeners.push(EVENTS.map(name => listeners.get(name).length))
    }

    const room = {
      id: payload.roomId ?? ROOM_ID,
      name: roomName,
      playback: snapshot(),
      queue: initialQueue,
      participants: [{ id: GUEST_ID, name: payload.username ?? "Host", role: "host", connectionStatus: "connected" }]
    }
    return { ok: true, room, userId: GUEST_ID }
  })
})

test("a Redis room recovers missed broadcasts and ignores an older roster", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
  const original = socket.emitWithAck.getMockImplementation()
  const participant = { id: GUEST_ID, name: "Host", role: "moderator", connectionStatus: "connected" }
  socket.emitWithAck.mockImplementation(async (event, payload) => {
    if (event === "get-room-state") {
      return {
        ok: true, room: { rosterVersion: 7, playback: snapshot({ version: 4 }), queue: initialQueue, participants: [participant] },
        messages: [{ id: "recovered", sequence: 2, timestamp: SERVER_EPOCH, type: "system", content: "Missed message" }]
      }
    }
    const result = await original(event, payload)
    if (event === "join-room") result.room.rosterVersion = 5
    return result
  })
  await mount()
  await act(async () => vi.advanceTimersByTime(15_000))
  expect(socket.emitWithAck).toHaveBeenCalledWith("get-room-state", { roomId: ROOM_ID })
  expect(container.textContent).toContain("Missed message")
  expect(button("Close Room")).toBeUndefined()
  act(() => receive("participants", [{ ...participant, role: "host" }], ROOM_ID, 6))
  expect(button("Close Room")).toBeUndefined()
})

test("displays a shared queue, validates links locally, and sends host actions with revisions", async () => {
  await mount()
  openTab("Queue")
  const field = container.querySelector('[aria-label="YouTube link or video ID to queue"]')
  fillInput(field, "https://youtube.com.example/watch?v=" + NEXT_VIDEO)
  await act(async () => button("Add to queue").click())
  expect(container.textContent).toContain("Enter a valid YouTube link or video ID.")
  expect(socket.emitWithAck).not.toHaveBeenCalledWith("add-queue-video", expect.anything())

  fillInput(field, "https://www.youtube.com/shorts/" + NEXT_VIDEO)
  await act(async () => button("Add to queue").click())
  expect(socket.emitWithAck).toHaveBeenCalledWith("add-queue-video", { roomId: ROOM_ID, videoId: NEXT_VIDEO })

  const item = { id: "first", videoId: NEXT_VIDEO, addedBy: GUEST_ID, createdAt: 1 }
  const other = { ...item, id: "second", videoId: "abcdefghijk" }
  const respond = socket.emitWithAck.getMockImplementation()
  socket.emitWithAck.mockImplementation((event, payload) => event === "get-queue-video-title" && payload.itemId === "first"
    ? Promise.resolve({ ok: true, title: "Available title" })
    : respond(event, payload))
  await act(async () => receive("queue-state", { version: 2, capacity: 20, items: [item, other] }, ROOM_ID))
  expect(container.querySelector('[aria-label="Queued videos"]').textContent).toContain("Available title")
  expect(container.querySelector('[aria-label="Queued videos"]').textContent).toContain(other.videoId)
  expect(container.querySelector("ol img").getAttribute("src")).toBe("https://i.ytimg.com/vi/" + NEXT_VIDEO + "/mqdefault.jpg")

  await act(async () => receive("queue-state", { version: 1, capacity: 20, items: [] }, ROOM_ID))
  await act(async () => receive("queue-state", { version: 3, capacity: 20, items: [] }, "OTHER2"))
  expect(container.querySelectorAll('[aria-label="Queued videos"] li')).toHaveLength(2)
  await act(async () => container.querySelector('[aria-label="Move video 1 down"]').click())
  expect(socket.emitWithAck).toHaveBeenCalledWith("move-queue-video", { roomId: ROOM_ID, itemId: item.id, toIndex: 1, queueVersion: 2 })
  await act(async () => container.querySelector('[aria-label="Remove video 1"]').click())
  expect(socket.emitWithAck).not.toHaveBeenCalledWith("remove-queue-video", expect.anything())
  await act(async () => button("Remove from queue").click())
  expect(socket.emitWithAck).toHaveBeenCalledWith("remove-queue-video", { roomId: ROOM_ID, itemId: item.id })
  await act(async () => button("Skip current video").click())
  expect(socket.emitWithAck).toHaveBeenCalledWith("skip-video", { roomId: ROOM_ID, videoId: FIRST_VIDEO, version: 0, queueVersion: 2 })

  await act(async () => receive("participants", [{ id: GUEST_ID, name: "Host", role: "participant" }], ROOM_ID))
  expect(button("Skip current video")).toBeUndefined()
  expect(container.querySelector('[aria-label="Remove video 1"]')).toBeNull()
  expect(field.disabled).toBe(false)
})

test("reconnects with the latest queue, reports a real end once, and applies the next video and queue together", async () => {
  const player = await mount()
  openTab("Queue")
  act(() => player.ready())
  const nextItem = { id: "first", videoId: NEXT_VIDEO, addedBy: GUEST_ID, createdAt: 1 }
  const queue = { version: 2, capacity: 20, items: [nextItem] }
  act(() => {
    socket.connected = false
    receive("disconnect", "transport close")
  })
  expect(button("Add to queue").disabled).toBe(true)
  initialQueue = queue
  await act(async () => {
    socket.connected = true
    receive("connect")
  })
  expect(container.querySelector('[aria-label="Queued videos"]').textContent).toContain(NEXT_VIDEO)

  await act(async () => playback({ currentTime: 119.9, isPlaying: true, version: 1 }))
  await act(async () => {
    player.position = 120
    player.phase = 0
    player.events.onStateChange({ data: 0, target: player })
    player.events.onStateChange({ data: 0, target: player })
  })
  const reports = socket.emitWithAck.mock.calls.filter(([event]) => event === "video-ended")
  expect(reports).toEqual([["video-ended", { roomId: ROOM_ID, videoId: FIRST_VIDEO, version: 1, duration: 120 }]])
  await act(async () => receive("playback-state", snapshot({
    videoId: NEXT_VIDEO, isPlaying: true, version: 2, updatedAt: SERVER_EPOCH + performance.now()
  }), ROOM_ID, { ...queue, version: 3, items: [] }))
  expect(container.textContent).toContain("The queue is empty.")
  expect(player.videoId).toBe(NEXT_VIDEO)

  await act(async () => {
    receive("queue-state", { ...queue, version: 4, items: [{ ...nextItem, id: "second", videoId: "abcdefghijk" }] }, ROOM_ID)
    player.events.onError({ data: 150, target: player })
  })
  expect(container.textContent).toContain("This YouTube video cannot be played in an embedded player.")
  expect(container.textContent).toContain("Use Skip current video to play the next queued video.")
  expect(button("Skip current video").disabled).toBe(false)
})

afterEach(async () => {
  if (root) await act(async () => unmount())
  container.remove()
  document.querySelector('script[src="https://www.youtube.com/iframe_api"]')?.remove()
  localStorage.removeItem("username")
  sessionStorage.clear()
  delete navigator.clipboard
  delete document.execCommand
  delete window.YT
  delete window.onYouTubeIframeAPIReady
  delete globalThis.IS_REACT_ACT_ENVIRONMENT
  vi.useRealTimers()
})

test("StrictMode creates one player per mount and cleans up its listeners and iframe", async () => {
  for (let cycle = 0; cycle < 2; cycle++) {
    const player = await mount()

    expect(players).toHaveLength(cycle + 1)
    expect(container.querySelectorAll("iframe")).toHaveLength(1)
    expect(container.querySelector("h1").textContent).toBe("Friday films")
    expect(container.textContent).toContain("Loading the YouTube player")
    expect(container.textContent).toContain("Connected")
    expect(EVENTS.map(event => listeners.get(event).length)).toEqual(EVENTS.map(() => 1))

    act(() => player.ready())
    expect(container.textContent).toContain("Loading room video")

    await act(async () => unmount())
    expect(player.destroy).toHaveBeenCalledTimes(1)
    expect(container.querySelector("iframe")).toBeNull()
    expect(EVENTS.map(event => listeners.get(event).length)).toEqual(EVENTS.map(() => 0))
    act(() => player.ready())
    expect(player.playVideo).not.toHaveBeenCalled()
  }

  expect(joinedWithListeners).toHaveLength(4)
  expect(joinedWithListeners).toEqual(joinedWithListeners.map(() => EVENTS.map(() => 1)))
  expect(socket.off.mock.calls).toHaveLength(socket.on.mock.calls.length)
  for (const [event, handler] of socket.on.mock.calls) expect(socket.off).toHaveBeenCalledWith(event, handler)
  expect(socket.disconnect).not.toHaveBeenCalled()
})

test("discards unmounted initialization while the shared script is still loading", async () => {
  delete window.YT
  await mount()
  const script = document.querySelector('script[src="https://www.youtube.com/iframe_api"]')
  expect(script).not.toBeNull()
  expect(players).toHaveLength(0)

  unmount()
  await mount()
  expect([...document.querySelectorAll('script[src="https://www.youtube.com/iframe_api"]')]).toEqual([script])

  await act(async () => {
    window.YT = { Player: MockPlayer }
    window.onYouTubeIframeAPIReady()
  })
  expect(players).toHaveLength(1)
  expect(container.querySelectorAll("iframe")).toHaveLength(1)
})

test("shows a loading error when the API script fails", async () => {
  delete window.YT
  await mount()
  const script = document.querySelector('script[src="https://www.youtube.com/iframe_api"]')
  await act(async () => script.dispatchEvent(new Event("error")))

  expect(container.querySelector('[role="alert"]').textContent).toMatch(/Could not load the YouTube API/)
  expect(container.textContent).not.toContain("Loading the YouTube player")
  expect(players).toHaveLength(0)
})

test("waits for the shared connection and rejoins after reconnect", async () => {
  socket.connected = false
  await mount()
  expect(socket.emitWithAck).not.toHaveBeenCalled()

  await act(async () => {
    socket.connected = true
    receive("connect")
  })
  expect(socket.emitWithAck).toHaveBeenCalledWith("join-room", { roomId: ROOM_ID, username: "Host" })
  expect(container.querySelector("h1").textContent).toBe("Friday films")

  act(() => {
    socket.connected = false
    receive("disconnect")
  })
  expect(container.textContent).toContain("Reconnecting to the room")
  expect(button("Sync Now").disabled).toBe(true)

  await act(async () => {
    socket.connected = true
    receive("connect")
  })
  expect(socket.emitWithAck.mock.calls.filter(([event]) => event === "join-room")).toHaveLength(1)
  expect(socket.emitWithAck).toHaveBeenCalledWith("resume-room", { roomId: ROOM_ID })
  expect(button("Sync Now").disabled).toBe(false)
  expect(container.querySelector("h1").textContent).toBe("Friday films")
  expect(players).toHaveLength(1)
})

test("applies the latest snapshot when the iframe becomes ready", async () => {
  const player = await mount()
  act(() => {
    playback({ videoId: FIRST_VIDEO, isPlaying: true, version: 1 })
    playback({ videoId: NEXT_VIDEO, currentTime: 19, version: 3 })
    playback({ videoId: FIRST_VIDEO, version: 2 })
  })
  expect(player.playVideo).not.toHaveBeenCalled()
  expect(player.cueVideoById).not.toHaveBeenCalled()

  act(() => player.ready())
  expect(player.cueVideoById).toHaveBeenCalledExactlyOnceWith(NEXT_VIDEO, 19)
  expect(player.playVideo).not.toHaveBeenCalled()
})

test("Sync Now requests an authoritative snapshot and corrects local drift", async () => {
  const player = await mount()
  act(() => player.ready())
  player.phase = 2
  player.position = 5
  socket.emitWithAck.mockResolvedValueOnce({ ok: true, state: snapshot({ currentTime: 0 }) })

  await act(async () => button("Sync Now").click())
  expect(socket.emitWithAck).toHaveBeenCalledWith("get-playback-state", { roomId: ROOM_ID })
  expect(player.seekTo).toHaveBeenCalledExactlyOnceWith(0, true)
})

test("reports invalid links and sends valid IDs through the existing socket event", async () => {
  await mount()
  submitVideo(`https://youtube.com.example/watch?v=${NEXT_VIDEO}`)

  expect(container.querySelector('[role="alert"]').textContent).toMatch(/valid YouTube/)
  expect(socket.emitWithAck).not.toHaveBeenCalledWith("change-video", expect.anything())

  await act(async () => submitVideo(`https://youtu.be/${NEXT_VIDEO}?si=example`))
  expect(socket.emitWithAck).toHaveBeenCalledWith("change-video", { roomId: ROOM_ID, videoId: NEXT_VIDEO })
  expect(container.querySelector('[role="alert"]')).toBeNull()
})

test("reports video errors and offers a local autoplay recovery button", async () => {
  const player = await mount()
  act(() => player.ready())

  await act(async () => player.events.onError({ data: 100, target: player }))
  expect(container.querySelector('[role="alert"]').textContent).toMatch(/unavailable or private/)
  await act(async () => player.events.onError({ data: 150, target: player }))
  expect(container.querySelector('[role="alert"]').textContent).toMatch(/embedded player/)

  act(() => playback({ videoId: NEXT_VIDEO, isPlaying: true, version: 1 }))
  expect(container.querySelector('[role="alert"]')).toBeNull()
  await act(async () => player.events.onAutoplayBlocked())
  expect(button("Click to start playback")).toBeTruthy()

  act(() => button("Click to start playback").click())
  expect(player.playVideo).toHaveBeenCalledTimes(1)
  expect(socket.emitWithAck).not.toHaveBeenCalledWith("play", expect.anything())
})

test("shows an error when the iframe never becomes ready and recovers on a late ready event", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const player = await mount()

  act(() => vi.advanceTimersByTime(15000))
  expect(container.querySelector('[role="alert"]').textContent).toMatch(/did not become ready/)
  expect(container.textContent).not.toContain("Loading the YouTube player")
  act(() => player.ready())
  expect(container.querySelector('[role="alert"]')).toBeNull()
})

test("Home creates a room without asking for a code and navigates on acknowledgement", async () => {
  await mount("/")
  fillInput(container.querySelector('input[name="roomName"]'), "Weekend")
  await act(async () => button("Create Room").click())

  expect(socket.emitWithAck).toHaveBeenCalledWith("create-room", { username: "Host", roomName: "Weekend" })
  expect(socket.emitWithAck).toHaveBeenCalledWith("join-room", { roomId: ROOM_ID, username: "Host" })
  expect(container.textContent).toContain("Weekend")
  expect(container.textContent).toContain(ROOM_ID)
  expect(players).toHaveLength(1)
})

test("a direct invitation asks for a username and joins the URL's room", async () => {
  localStorage.removeItem("username")
  await mount("/room/" + ROOM_ID.toLowerCase())
  expect(socket.emitWithAck).not.toHaveBeenCalled()
  expect(players).toHaveLength(0)

  await act(async () => button("Join Room").click())
  expect(container.querySelector('[role="alert"]').textContent).toMatch(/username/)
  fillInput(container.querySelector('input[name="username"]'), "Guest")
  await act(async () => button("Join Room").click())

  expect(socket.emitWithAck.mock.calls.filter(([event]) => event === "join-room")).toEqual([
    ["join-room", { roomId: ROOM_ID, username: "Guest" }]
  ])
  openTab("Participants")
  expect(container.querySelector('[role="tabpanel"]:not([hidden]) li').textContent).toMatch(/Guest.*host/)
  expect(players).toHaveLength(1)
})

test.each(["/room", "/room/", "/room/bad", "/room/PARTY2/extra", "/room/%2F"])("rejects malformed invitation %s before sending a room request", async path => {
  await mount(path)

  expect(container.querySelector('[role="alert"]').textContent).toMatch(/six-character room code/)
  expect(socket.emitWithAck).not.toHaveBeenCalled()
  expect(players).toHaveLength(0)
})

test("a missing room displays the acknowledgement and a way back home", async () => {
  socket.emitWithAck.mockResolvedValue({ ok: false, error: { code: "ROOM_NOT_FOUND", message: "This room does not exist." } })
  await mount()

  expect(container.querySelector('[role="alert"]').textContent).toBe("This room does not exist.")
  expect(players).toHaveLength(0)
  expect(button("Join Room")).toBeUndefined()
  expect(container.querySelector('a[href="/"]').textContent).toContain("Back to Home")
})

test("copies the invitation and code and confirms explicit leave before returning Home", async () => {
  const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) }
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard })
  const player = await mount()

  await act(async () => button("Copy Invitation Link").click())
  expect(clipboard.writeText).toHaveBeenCalledWith(new URL("/room/" + ROOM_ID, window.location.origin).href)
  expect(container.querySelector('p[role="status"]').textContent).toBe("Invite link copied!")
  await act(async () => button("Copy Room Code").click())
  expect(clipboard.writeText).toHaveBeenCalledWith(ROOM_ID)

  await act(async () => button("Leave Room").click())
  expect(socket.emitWithAck).not.toHaveBeenCalledWith("leave-room", expect.anything())
  await act(async () => button("Leave room now").click())
  expect(socket.emitWithAck.mock.calls.filter(([event]) => event === "leave-room")).toEqual([
    ["leave-room", { roomId: ROOM_ID }]
  ])
  expect(button("Create Room")).toBeTruthy()
  expect(player.destroy).toHaveBeenCalledTimes(1)
  expect(socket.disconnect).not.toHaveBeenCalled()
})

test("falls back to browser selection when clipboard access is denied and offers manual copying if it fails", async () => {
  const invite = new URL("/room/" + ROOM_ID, window.location.origin).href
  const writeText = vi.fn().mockRejectedValue(new DOMException("Clipboard denied", "NotAllowedError"))
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } })
  document.execCommand = vi.fn(() => {
    const field = document.querySelector("textarea[readonly]")
    expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe(invite)
    return true
  }).mockReturnValueOnce(false)
  await mount()

  await act(async () => button("Copy Invitation Link").click())
  expect(container.textContent).toContain("Couldn't copy the invite link.")
  expect(container.querySelector('input[aria-label="Text to copy"]').value).toBe(invite)
  expect(container.textContent).not.toContain("Invite link copied!")

  await act(async () => button("Copy Invitation Link").click())
  expect(document.execCommand).toHaveBeenCalledWith("copy")
  expect(container.textContent).toContain("Invite link copied!")
  expect(container.querySelector('input[aria-label="Text to copy"]')).toBeNull()
  expect(document.querySelector("textarea[readonly]")).toBeNull()
})

test("ignores roster and playback packets scoped to a different room", async () => {
  const player = await mount()
  act(() => {
    player.ready()
    receive("participants", [{ id: socket.id, name: "Other room", role: "host" }], "OTHER2")
    playback({ videoId: NEXT_VIDEO, isPlaying: true, version: 1 }, "OTHER2")
  })

  expect(container.textContent).not.toContain("Other room")
  expect(player.playVideo).not.toHaveBeenCalled()
  expect(player.cueVideoById).toHaveBeenCalledExactlyOnceWith(FIRST_VIDEO, 0)
})

test("role and moderation controls follow the stable guest ID in the server roster", async () => {
  await mount()
  const host = { id: "guest-2", name: "New host", role: "host" }
  const ownUser = { id: GUEST_ID, name: "Host", role: "participant" }
  const guest = { id: "guest-3", name: "Guest", role: "participant" }

  act(() => receive("participants", [host, ownUser, guest], ROOM_ID))
  expect(button("Close Room")).toBeUndefined()
  expect(button("Seek")).toBeUndefined()
  expect(button("Remove")).toBeUndefined()

  act(() => receive("participants", [host, { ...ownUser, role: "moderator" }, guest], ROOM_ID))
  expect(button("Seek")).toBeTruthy()
  expect(button("Change Video")).toBeUndefined()
  expect(button("Make moderator")).toBeUndefined()

  openTab("Participants")
  await act(async () => button("Remove").click())
  expect(container.querySelector("dialog[open]").textContent).toContain("Remove")
  await act(async () => button("Remove participant").click())
  expect(socket.emitWithAck).toHaveBeenCalledWith("remove-member", { roomId: ROOM_ID, targetId: guest.id })

  act(() => receive("participants", [{ ...host, role: "participant" }, { ...ownUser, role: "host" }, guest], ROOM_ID))
  expect(button("Close Room")).toBeTruthy()
  expect(button("Change Video")).toBeTruthy()
  await act(async () => button("Make moderator").click())
  expect(socket.emitWithAck).toHaveBeenCalledWith("set-moderator", { roomId: ROOM_ID, targetId: host.id, enabled: true })
})

test("room removal destroys the player and displays the notice without retrying the join", async () => {
  const player = await mount()
  const joinCount = socket.emitWithAck.mock.calls.filter(([event]) => event === "join-room").length

  await act(async () => receive("room-ended", { roomId: ROOM_ID, reason: "removed", message: "You were removed." }))
  expect(container.querySelector('[role="alert"]').textContent).toBe("You were removed.")
  expect(player.destroy).toHaveBeenCalledExactlyOnceWith()
  expect(button("Join Room")).toBeUndefined()
  expect(socket.emitWithAck.mock.calls.filter(([event]) => event === "join-room")).toHaveLength(joinCount)
})

test("denied actions leave local playback untouched and authorized snapshots can seek", async () => {
  const player = await mount()
  socket.emitWithAck.mockResolvedValueOnce({ ok: false, error: { code: "FORBIDDEN", message: "Action denied." } })
  const playButton = [...container.querySelectorAll("button")].find(node => node.textContent.includes("Play"))
  await act(async () => playButton.click())

  expect(container.querySelector('[role="alert"]').textContent).toBe("Action denied.")
  expect(player.playVideo).not.toHaveBeenCalled()
  act(() => {
    playback({ videoId: NEXT_VIDEO, currentTime: 20, version: 1 })
    player.ready()
  })
  expect(player.cueVideoById).toHaveBeenCalledExactlyOnceWith(NEXT_VIDEO, 20)

  player.phase = 2
  act(() => playback({ videoId: NEXT_VIDEO, currentTime: 30, version: 2 }))
  expect(player.seekTo).toHaveBeenCalledExactlyOnceWith(30, true)
})

test("refresh resumes a stored membership without relying on the display name", async () => {
  localStorage.removeItem("username")
  rememberRoom(ROOM_ID)
  const player = await mount()

  expect(socket.emitWithAck).toHaveBeenCalledWith("resume-room", { roomId: ROOM_ID })
  expect(socket.emitWithAck).not.toHaveBeenCalledWith("join-room", expect.anything())
  expect(container.querySelector("h1").textContent).toBe("Friday films")
  expect(player).toBeDefined()
})

test.each(["STORAGE_BUSY", "SERVER_DRAINING"])("allows retrying after %s without discarding the saved membership", async code => {
  rememberRoom(ROOM_ID)
  await mount()
  socket.emitWithAck.mockClear()
  socket.emitWithAck.mockResolvedValueOnce({ ok: false, error: { code, message: "Please try again shortly." } })
  await act(async () => receive("connect"))
  expect(container.querySelector('[role="alert"]').textContent).toBe("Please try again shortly.")
  expect(button("Retry connection")).toBeTruthy()

  await act(async () => button("Retry connection").click())
  expect(socket.emitWithAck.mock.calls.filter(([event]) => event === "resume-room")).toHaveLength(2)
  expect(container.querySelector("h1").textContent).toBe("Friday films")
})

test("shared commands are dropped offline and the replacement snapshot is applied before controls return", async () => {
  const player = await mount()
  act(() => player.ready())
  player.phase = 2
  const playButton = [...container.querySelectorAll("button")].find(node => node.textContent.includes("Play"))
  act(() => {
    socket.connected = false
    receive("disconnect", "transport close")
    playButton.click()
  })

  expect(playButton.closest("fieldset").disabled).toBe(true)
  expect(socket.emitWithAck).not.toHaveBeenCalledWith("play", expect.anything())

  let recover
  socket.emitWithAck.mockImplementationOnce(() => new Promise(resolve => { recover = resolve }))
  act(() => {
    socket.connected = true
    receive("connect")
  })
  expect(button("Sync Now").disabled).toBe(true)
  await act(async () => recover({
    ok: true,
    userId: GUEST_ID,
    room: {
      id: ROOM_ID, name: roomName,
      participants: [{ id: GUEST_ID, name: "Host", role: "host", connectionStatus: "connected" }],
      playback: snapshot({ currentTime: 23, version: 10 })
    }
  }))

  expect(button("Sync Now").disabled).toBe(false)
  expect(player.seekTo).toHaveBeenCalledExactlyOnceWith(23, true)
  await act(async () => playButton.click())
  expect(socket.volatile.timeout).toHaveBeenCalledWith(5000)
  expect(socket.emitWithAck.mock.calls.filter(([event]) => event === "play")).toEqual([["play", { roomId: ROOM_ID }]])
})

test("shows reconnecting guests and distinguishes a failed connection from an expired room", async () => {
  await mount()
  act(() => {
    receive("participants", [
      { id: GUEST_ID, name: "Host", role: "host", connectionStatus: "connected" },
      { id: "guest-2", name: "Viewer", role: "participant", connectionStatus: "reconnecting" }
    ], ROOM_ID)
    socket.connected = false
    receive("disconnect", "ping timeout")
  })
  openTab("Participants")
  expect(container.querySelector('[role="tabpanel"]:not([hidden]) li:last-child').textContent).toContain("Reconnecting")
  act(() => managerListeners.get("reconnect_failed")())
  expect(container.textContent).toContain("Connection failed")
  expect(button("Retry connection")).toBeTruthy()

  socket.emitWithAck.mockResolvedValueOnce({ ok: false, error: { code: "ROOM_EXPIRED", message: "This room has expired." } })
  await act(async () => {
    socket.connected = true
    receive("connect")
  })
  expect(container.querySelector('[role="alert"]').textContent).toBe("This room has expired.")
  expect(button("Sync Now")).toBeUndefined()
})

test("leaving offline releases the room on reconnection without resuming it", async () => {
  await mount()
  act(() => {
    socket.connected = false
    receive("disconnect", "transport close")
  })
  await act(async () => button("Leave Room").click())
  await act(async () => button("Leave room now").click())
  expect(button("Create Room")).toBeTruthy()
  expect(socket.emitWithAck).not.toHaveBeenCalledWith("leave-room", { roomId: ROOM_ID })

  await act(async () => {
    socket.connected = true
    flushPendingLeave()
  })
  expect(socket.emitWithAck).toHaveBeenCalledWith("leave-room", { roomId: ROOM_ID })
  expect(socket.emitWithAck).not.toHaveBeenCalledWith("resume-room", { roomId: ROOM_ID })
})

test("a successful rejoin supersedes a pending offline leave", async () => {
  socket.connected = false
  await leaveRoomSession(ROOM_ID)
  socket.connected = true
  socket.emitWithAck.mockResolvedValueOnce({ ok: false, error: { code: "STORAGE_BUSY", message: "Retry." } })
  await act(async () => flushPendingLeave())
  expect(socket.emitWithAck).toHaveBeenCalledWith("leave-room", { roomId: ROOM_ID })
  rememberRoom(ROOM_ID)
  socket.emitWithAck.mockClear()
  await act(async () => flushPendingLeave())
  expect(socket.emitWithAck).not.toHaveBeenCalled()
})

test("retries a video-end report after temporary storage contention", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const player = await mount()
  act(() => player.ready())
  await act(async () => playback({ currentTime: 119.9, isPlaying: true, version: 1 }))
  socket.emitWithAck.mockResolvedValueOnce({ ok: false, error: { code: "STORAGE_BUSY", message: "Retry." } })
  await act(async () => {
    player.position = 120
    player.phase = 0
    player.events.onStateChange({ data: 0, target: player })
  })
  const reports = () => socket.emitWithAck.mock.calls.filter(([event]) => event === "video-ended")
  expect(reports()).toHaveLength(1)
  await act(async () => vi.advanceTimersByTimeAsync(1000))
  expect(reports()).toEqual([reports()[0], reports()[0]])
})
