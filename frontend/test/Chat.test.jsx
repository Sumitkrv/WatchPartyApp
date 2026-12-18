// @vitest-environment jsdom
import { act, StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import Chat from "../src/components/Chat"

const socket = vi.hoisted(() => ({
  connected: true,
  on: vi.fn(),
  off: vi.fn(),
  timeout: vi.fn(),
  emitWithAck: vi.fn()
}))
vi.mock("../src/socket", () => ({ socket }))

let container
let root
let handlers
const roomId = "PARTY2"
const userId = "self"
const timestamp = Date.UTC(2026, 0, 1, 12)

function message(sequence, content, changes = {}) {
  return { id: String(sequence), sequence, content, timestamp, senderId: "guest", username: "Viewer", role: "moderator", ...changes }
}

async function render(changes = {}) {
  await act(async () => {
    root.render(<StrictMode><Chat roomId={roomId} userId={userId} connected connectionId="tab-1" {...changes} /></StrictMode>)
  })
}

function receive(entry, source = roomId) {
  act(() => {
    for (const handler of handlers) handler(entry, source)
  })
}

function button(text) {
  return [...container.querySelectorAll("button")].find(node => node.textContent.trim() === text)
}

function fill(value) {
  const textarea = container.querySelector("textarea")
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set
  act(() => {
    setValue.call(textarea, value)
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  handlers = new Set()
  vi.resetAllMocks()
  socket.connected = true
  socket.on.mockImplementation((event, handler) => {
    if (event === "chat-message") handlers.add(handler)
  })
  socket.off.mockImplementation((event, handler) => {
    if (event === "chat-message") handlers.delete(handler)
  })
  socket.timeout.mockReturnValue(socket)
  socket.emitWithAck.mockResolvedValue({ ok: true, messages: [] })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  if (root) act(() => root.unmount())
  container.remove()
  delete globalThis.IS_REACT_ACT_ENVIRONMENT
})

test("loads history after listening, merges live messages, and renders content as plain text", async () => {
  const entry = message(1, "Hello <b>world</b> 😀")
  socket.emitWithAck.mockImplementation(async event => {
    expect(event).toBe("get-chat-history")
    expect(handlers.size).toBe(1)
    return { ok: true, messages: [entry] }
  })
  await render()
  receive(entry)
  receive(message(2, "From another room"), "ANOTH2")

  expect(container.querySelectorAll("ol li")).toHaveLength(1)
  expect(container.querySelector("ol p").textContent).toBe(entry.content)
  expect(container.querySelector("ol b")).toBeNull()
  expect(container.querySelector("time").dateTime).toBe(new Date(timestamp).toISOString())
  expect(container.querySelector("ol").textContent).toContain("moderator")

  act(() => root.unmount())
  root = null
  expect(handlers.size).toBe(0)
  for (const [event, handler] of socket.on.mock.calls) expect(socket.off).toHaveBeenCalledWith(event, handler)
})

test("refreshes history on reconnect and reports unread messages without moving the reader", async () => {
  await render()
  receive(message(1, "Old message"))
  const list = container.querySelector("ol")
  Object.defineProperties(list, { scrollHeight: { value: 500 }, clientHeight: { value: 200 } })
  list.scrollTop = 20
  act(() => list.dispatchEvent(new Event("scroll")))
  receive(message(2, "Live message"))
  expect(list.scrollTop).toBe(20)
  expect(button("1 unread · Jump to latest")).toBeDefined()

  socket.connected = false
  await render({ connected: false })
  expect(container.querySelector("textarea").disabled).toBe(true)
  socket.connected = true
  socket.emitWithAck.mockResolvedValue({ ok: true, messages: [
    message(1, "Old message"), message(2, "Live message"), message(3, "While offline")
  ] })
  await render({ connectionId: "tab-2" })
  expect(list.scrollTop).toBe(20)
  expect([...list.querySelectorAll("p")].map(node => node.textContent)).toEqual([
    "Old message", "Live message", "While offline"
  ])
  await act(async () => button("2 unread · Jump to latest").click())
  expect(list.scrollTop).toBe(500)
  expect(button("2 unread · Jump to latest")).toBeUndefined()
})

test("sends emoji, exposes pending and failed states, and retries using the same request ID", async () => {
  await render()
  let fail
  socket.emitWithAck.mockImplementationOnce(() => new Promise((resolve, reject) => { fail = reject }))
  fill("Hello ")
  act(() => button("😀").click())
  await act(async () => button("Send").click())
  const [, first] = socket.emitWithAck.mock.calls.at(-1)
  expect(first.content).toBe("Hello 😀")
  expect(container.querySelector('[role="status"]').textContent).toBe("Sending…")
  await act(async () => fail(new Error("timeout")))
  expect(container.querySelector('[role="alert"]').textContent).toContain("Failed to send")

  const entry = message(1, first.content, { senderId: userId, clientMessageId: first.clientMessageId })
  socket.emitWithAck.mockResolvedValueOnce({ ok: true, message: entry, duplicate: true })
  await act(async () => button("Retry message").click())
  expect(socket.emitWithAck).toHaveBeenLastCalledWith("send-chat-message", first)
  receive(entry)
  expect(container.querySelectorAll("ol li")).toHaveLength(1)
  expect(container.querySelector("ol").textContent).toContain("Sent")
  expect(button("Retry message")).toBeUndefined()
})

test("counts a late recovered message once and excludes messages outside the retained window", async () => {
  await render({ active: false, historyLimit: 2 })
  receive(message(3, "Newest"))
  expect(button("1 unread · Jump to latest")).toBeDefined()
  const recoveredMessages = [message(1, "Outside history"), message(2, "Arrived late"), message(3, "Newest")]
  await render({ active: false, historyLimit: 2, recoveredMessages })
  expect(button("2 unread · Jump to latest")).toBeDefined()
  await render({ active: false, historyLimit: 2, recoveredMessages: [...recoveredMessages] })
  expect(button("2 unread · Jump to latest")).toBeDefined()
  expect(container.querySelector("ol").textContent).not.toContain("Outside history")
})
