// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest"
import { loadYouTubeApi } from "../src/youtube/loadYouTubeApi"

const API_URL = "https://www.youtube.com/iframe_api"

function scripts() {
  return document.querySelectorAll(`script[src="${API_URL}"]`)
}

afterEach(() => {
  delete window.YT
  delete window.onYouTubeIframeAPIReady
  scripts().forEach(script => script.remove())
  vi.useRealTimers()
})

test("shares one script and one pending promise across callers", async () => {
  const first = loadYouTubeApi()
  const second = loadYouTubeApi()

  expect(second).toBe(first)
  expect(scripts()).toHaveLength(1)
  window.YT = { Player: vi.fn() }
  window.onYouTubeIframeAPIReady()

  await expect(first).resolves.toBe(window.YT)
  await expect(loadYouTubeApi()).resolves.toBe(window.YT)
  expect(scripts()).toHaveLength(1)
  expect(window.onYouTubeIframeAPIReady).toBeUndefined()
})

test("uses an already loaded API without appending a script", async () => {
  window.YT = { Player: vi.fn() }

  await expect(loadYouTubeApi()).resolves.toBe(window.YT)
  expect(scripts()).toHaveLength(0)
})

test("reuses a loading script and restores a pre-existing callback", async () => {
  const script = document.createElement("script")
  script.src = API_URL
  document.head.append(script)
  const previousReady = vi.fn()
  window.onYouTubeIframeAPIReady = previousReady

  const loading = loadYouTubeApi()
  expect([...scripts()]).toEqual([script])
  window.YT = { Player: vi.fn() }
  window.onYouTubeIframeAPIReady()

  await expect(loading).resolves.toBe(window.YT)
  expect(previousReady).toHaveBeenCalledTimes(1)
  expect(window.onYouTubeIframeAPIReady).toBe(previousReady)
})

test("reports script failure and releases the failed script for a later attempt", async () => {
  const failed = expect(loadYouTubeApi()).rejects.toThrow("Could not load the YouTube API")
  scripts()[0].dispatchEvent(new Event("error"))
  await failed
  expect(scripts()).toHaveLength(0)

  const loading = loadYouTubeApi()
  window.YT = { Player: vi.fn() }
  window.onYouTubeIframeAPIReady()
  await expect(loading).resolves.toBe(window.YT)
  expect(scripts()).toHaveLength(1)
})

test("rejects if the API never signals readiness", async () => {
  vi.useFakeTimers()
  const failed = expect(loadYouTubeApi()).rejects.toThrow("took too long")

  await vi.advanceTimersByTimeAsync(15000)
  await failed
  expect(window.onYouTubeIframeAPIReady).toBeUndefined()
  expect(scripts()).toHaveLength(0)
})
