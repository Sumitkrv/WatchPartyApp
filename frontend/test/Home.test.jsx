// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes, useParams } from "react-router"
import { afterEach, expect, test, vi } from "vitest"
import Home from "../src/pages/Home"
import { requestRoom } from "../src/roomRequests"

vi.mock("../src/socket", () => ({ socket: { on: vi.fn() } }))
vi.mock("../src/roomRequests", async importOriginal => ({
  ...await importOriginal(), requestRoom: vi.fn()
}))

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  localStorage.clear()
  vi.resetAllMocks()
})

function JoinedRoom() {
  return <h1>Joined {useParams().roomId}</h1>
}

function renderHome() {
  render(<MemoryRouter><Routes>
    <Route path="/" element={<Home />} />
    <Route path="/room/:roomId" element={<JoinedRoom />} />
  </Routes></MemoryRouter>)
  return userEvent.setup()
}

test("focuses the missing username and validates and normalizes a room code", async () => {
  const user = renderHome()
  const username = screen.getByRole("textbox", { name: "Username" })
  const code = screen.getByRole("textbox", { name: "Room code" })
  await user.click(screen.getByRole("button", { name: "Join Room" }))
  expect(screen.getByRole("alert").textContent).toMatch(/enter a username/i)
  expect(document.activeElement).toBe(username)
  await user.type(username, "Viewer")
  await user.type(code, "xx")
  await user.click(screen.getByRole("button", { name: "Join Room" }))
  expect(screen.getByRole("alert").textContent).toMatch(/six-character room code/i)
  await user.clear(code)
  await user.type(code, "aBc234")
  await user.click(screen.getByRole("button", { name: "Join Room" }))
  expect(await screen.findByRole("heading", { name: "Joined ABC234" })).toBeTruthy()
  expect(requestRoom).not.toHaveBeenCalled()
})

test("blocks repeated creation while waiting and restores the form after a rejected request", async () => {
  let resolveCreate
  vi.mocked(requestRoom).mockImplementationOnce(() => new Promise(resolve => { resolveCreate = resolve }))
  const user = renderHome()
  await user.type(screen.getByRole("textbox", { name: "Username" }), " Host ")
  await user.type(screen.getByRole("textbox", { name: /room name/i }), "Movie night")
  await user.dblClick(screen.getByRole("button", { name: "Create Room" }))
  expect(requestRoom).toHaveBeenCalledExactlyOnceWith("create-room", { username: "Host", roomName: "Movie night" })
  expect(screen.getByRole("button", { name: /creating room/i }).disabled).toBe(true)
  expect(screen.getByRole("button", { name: "Join Room" }).disabled).toBe(true)
  resolveCreate({ ok: false, error: { message: "Try again shortly." } })
  expect((await screen.findByRole("alert")).textContent).toContain("Try again shortly.")
  expect(screen.getByRole("button", { name: "Create Room" }).disabled).toBe(false)
})
