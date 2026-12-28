import { expect, test } from "@playwright/test"
import { installPlayerMock } from "./mockPlayer.js"

const FIRST_VIDEO = "M7lc1UVf-VE"
const NEXT_VIDEO = "aqz-KE-bpKQ"
const ROOM_NAME = "Movie night"

const partyTest = test.extend({
  guest: async ({ browser, baseURL }, provide) => {
    const contexts = []
    await provide(async () => {
      const context = await browser.newContext({ baseURL })
      contexts.push(context)
      await context.addInitScript(installPlayerMock)
      await context.route(/^https?:\/\/(?!127\.0\.0\.1:(4177|4178)(\/|$))/, route => route.abort())
      let webSocket
      await context.routeWebSocket(/\/socket\.io\/.*transport=websocket/, route => {
        webSocket = { browser: route, server: route.connectToServer() }
      })
      return {
        page: await context.newPage(),
        async disconnect() {
          await expect.poll(() => Boolean(webSocket)).toBe(true)
          await context.setOffline(true)
          await webSocket.server.close()
          await webSocket.browser.close()
        },
        reconnect: () => context.setOffline(false)
      }
    })
    await Promise.all(contexts.map(context => context.close()))
  }
})

async function join(page, invitation, username) {
  await page.goto(invitation)
  await expect(page.getByRole("heading", { name: /join room/i })).toBeVisible()
  await page.getByRole("textbox", { name: "Username" }).fill(username)
  await page.getByRole("button", { name: "Join Room", exact: true }).click()
  await expect(page.getByRole("heading", { name: ROOM_NAME })).toBeVisible()
}

function player(page) {
  return page.getByTestId("mock-youtube")
}

partyTest("room layout fits mobile, tablet, and desktop with keyboard-operable tabs", async ({ guest }) => {
  const { page } = await guest()
  await page.goto("/")
  await page.getByRole("textbox", { name: "Username" }).fill("Layout reviewer")
  await page.getByRole("button", { name: "Create Room", exact: true }).click()
  await expect(player(page)).toBeVisible()
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    const layout = await player(page).evaluate(element => ({
      scrollWidth: document.documentElement.scrollWidth,
      viewportWidth: document.documentElement.clientWidth,
      frame: element.getBoundingClientRect().toJSON()
    }))
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.viewportWidth)
    expect(layout.frame.height).toBeGreaterThanOrEqual(200)
    expect(layout.frame.width).toBeGreaterThanOrEqual(200)
  }
  const chat = page.getByRole("tab", { name: "Chat" })
  await chat.focus()
  await chat.press("ArrowRight")
  await expect(page.getByRole("tab", { name: "Participants" })).toBeFocused()
  await expect(page.getByRole("tabpanel", { name: "Participants" })).toBeVisible()
})

partyTest("a host, moderator and participant share a room through refresh and network loss", async ({ guest }) => {
  const { page: host } = await guest()
  const moderator = await guest()
  const { page: viewer } = await guest()
  const mod = moderator.page

  await host.goto("/")
  await host.getByRole("textbox", { name: "Username" }).fill("Alice")
  await host.getByRole("textbox", { name: /room name/i }).fill(ROOM_NAME)
  await host.getByRole("button", { name: "Create Room", exact: true }).click()
  await expect(host.getByRole("heading", { name: ROOM_NAME })).toBeVisible()
  await host.getByRole("button", { name: "Copy Invitation Link" }).click()
  await expect(host.getByText("Invite link copied!")).toBeVisible()
  const invitation = await host.evaluate(() => window.copiedInvitation)
  expect(invitation).toBe(host.url())
  await join(mod, invitation, "Morgan")

  await host.getByRole("textbox", { name: "YouTube link or video ID", exact: true }).fill(FIRST_VIDEO)
  await host.getByRole("button", { name: "Change Video" }).click()
  await host.getByRole("button", { name: "Play", exact: true }).click()
  await join(viewer, invitation, "Vera")
  await expect(player(viewer)).toHaveAttribute("data-video", FIRST_VIDEO)
  await expect(player(viewer)).toHaveAttribute("data-state", "1")
  await expect(viewer.getByRole("button", { name: "Play", exact: true })).toHaveCount(0)

  await host.getByRole("tab", { name: "Participants" }).click()
  await host.getByLabel("Moderation actions for Morgan", { exact: true }).click()
  await host.getByRole("button", { name: "Make moderator" }).click()
  await expect(mod.getByRole("button", { name: "Pause", exact: true })).toBeEnabled()
  await expect(mod.getByRole("button", { name: "Change Video" })).toHaveCount(0)
  await mod.getByRole("button", { name: "Pause", exact: true }).click()
  await mod.getByRole("spinbutton", { name: "Seek position in seconds" }).fill("22")
  await mod.getByRole("button", { name: "Seek", exact: true }).click()
  await expect(player(viewer)).toHaveAttribute("data-position", "22")

  await viewer.getByRole("tab", { name: "Queue" }).click()
  await viewer.getByRole("textbox", { name: "YouTube link or video ID to queue" }).fill(NEXT_VIDEO)
  await viewer.getByRole("button", { name: "Add to queue" }).click()
  await expect(viewer.getByRole("list", { name: "Queued videos" }).getByRole("listitem")).toHaveCount(1)
  await expect(viewer.getByRole("button", { name: /remove video/i })).toHaveCount(0)

  await viewer.reload()
  await expect(viewer.getByRole("heading", { name: ROOM_NAME })).toBeVisible()
  await expect(viewer.getByText("3 participants", { exact: true })).toBeVisible()
  await expect(player(viewer)).toHaveAttribute("data-position", "22")

  await moderator.disconnect()
  await expect(mod.getByRole("button", { name: "Play", exact: true })).toBeDisabled()
  const roster = host.getByRole("tabpanel", { name: "Participants" })
  await expect(roster.getByRole("listitem").filter({ hasText: "Morgan" })).toContainText(/reconnecting/i)
  await viewer.getByRole("tab", { name: /^chat/i }).click()
  await viewer.getByRole("textbox", { name: "Chat message" }).fill("See you in the next video!")
  await viewer.getByRole("button", { name: "Send", exact: true }).click()
  await host.getByRole("tab", { name: /^chat/i }).click()
  await expect(host.getByText("See you in the next video!")).toBeVisible()
  await moderator.reconnect()
  await expect(mod.getByRole("button", { name: "Play", exact: true })).toBeEnabled()
  await expect(mod.getByText("See you in the next video!")).toBeVisible()
  await expect(player(mod)).toHaveAttribute("data-position", "22")

  await host.getByRole("tab", { name: "Queue" }).click()
  await host.getByRole("button", { name: "Skip current video" }).click()
  await expect(player(viewer)).toHaveAttribute("data-video", NEXT_VIDEO)
  await expect(player(mod)).toHaveAttribute("data-video", NEXT_VIDEO)
  await host.getByRole("button", { name: "Leave Room", exact: true }).click()
  await host.getByRole("button", { name: "Leave room now" }).click()
  await expect(mod.getByRole("button", { name: "Change Video" })).toBeVisible()
  await expect(viewer.getByText("2 participants", { exact: true })).toBeVisible()
})

partyTest("an invite survives a failed guest session request and reports when the room has closed", async ({ guest }) => {
  const { page: host } = await guest()
  const { page: viewer } = await guest()
  await host.goto("/")
  await host.getByRole("textbox", { name: "Username" }).fill("Host")
  await host.getByRole("textbox", { name: /room name/i }).fill(ROOM_NAME)
  await host.getByRole("button", { name: "Create Room", exact: true }).click()
  await expect(host.getByRole("heading", { name: ROOM_NAME })).toBeVisible()
  const invitation = host.url()

  await viewer.route("**/guest-session", route => route.abort())
  const response = await viewer.goto(invitation)
  expect(response.status()).toBe(200)
  await viewer.getByRole("textbox", { name: "Username" }).fill("Viewer")
  await viewer.getByRole("button", { name: "Join Room", exact: true }).click()
  await expect(viewer.getByText("Couldn't reach the room server.", { exact: false })).toBeVisible()
  await viewer.unroute("**/guest-session")
  await viewer.getByRole("button", { name: "Retry connection" }).click()
  await expect(viewer.getByRole("heading", { name: ROOM_NAME })).toBeVisible()
  await expect(host.getByText("2 participants", { exact: true })).toBeVisible()
  await expect(viewer).toHaveURL(invitation)

  await host.getByRole("button", { name: "Close Room", exact: true }).click()
  await host.getByRole("button", { name: "Close room for everyone" }).click()
  await expect(viewer.getByRole("alert")).toContainText("The host closed this room.")
  await viewer.reload()
  await expect(viewer.getByRole("alert")).toContainText("This room does not exist or has closed.")
  await expect(viewer.getByRole("link", { name: "Back to Home" })).toBeVisible()

  await viewer.goto("/room/")
  await expect(viewer.getByRole("heading", { name: "Invalid invitation" })).toBeVisible()
})
