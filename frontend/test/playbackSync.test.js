import { expect, test, vi } from "vitest"
import { createPlaybackSync } from "../src/youtube/playbackSync"
import { createClockEstimator, expectedPosition } from "../src/youtube/playbackTiming"

const VIDEO = "dQw4w9WgXcQ"
const NEXT_VIDEO = "a_B-cD3EfG4"
const EPOCH = 1_700_000_000_000

function state(changes = {}) {
  return { videoId: VIDEO, isPlaying: true, currentTime: 10, updatedAt: EPOCH, playbackRate: 1, version: 1, ...changes }
}

function fakePlayer({ position = 0, phase = 1, rate = 1, videoId = VIDEO, rates = [0.5, 1, 1.5, 2] } = {}) {
  return {
    getVideoUrl: () => videoId && "https://youtu.be/" + videoId,
    getPlayerState: () => phase,
    getCurrentTime: () => position,
    getDuration: () => 120,
    getPlaybackRate: () => rate,
    getAvailablePlaybackRates: () => rates,
    setPlaybackRate: vi.fn(next => { rate = next }),
    playVideo: vi.fn(() => { phase = 1 }),
    pauseVideo: vi.fn(() => { phase = 2 }),
    seekTo: vi.fn(next => { position = next }),
    cueVideoById: vi.fn((id, seconds) => {
      videoId = id
      position = seconds
      phase = 5
      rate = 1
    }),
    setPhase(next) { phase = next },
    setPosition(next) { position = next },
    setVideo(next) { videoId = next }
  }
}

function makeSync(localNow, serverNow) {
  const sync = createPlaybackSync({ now: localNow })
  const current = localNow()
  sync.recordClockSample(current - 70, current + 70, serverNow)
  return sync
}

test("a shorter round trip contributes the clock offset instead of the most recent response", () => {
  const clock = createClockEstimator()
  expect(clock.estimate(100)).toBeNull()
  expect(clock.record(300, 200, EPOCH)).toBe(false)
  clock.record(450, 550, EPOCH + 1000)
  clock.record(1000, 1400, EPOCH + 1950)
  expect(clock.estimate(1500)).toBe(EPOCH + 2000)
})

test("expected position uses elapsed server time and the room rate and stops at duration", () => {
  const faster = state({ playbackRate: 1.5 })
  expect(expectedPosition(faster, EPOCH + 2000)).toBe(13)
  expect(expectedPosition(faster, EPOCH - 30)).toBe(10)
  expect(expectedPosition(faster, EPOCH + 20000, 12)).toBe(12)
  expect(expectedPosition(state({ isPlaying: false }), EPOCH + 5000)).toBe(10)
})

test("two clients with different clock origins and round trips converge on the same position", () => {
  const host = fakePlayer({ position: 0, phase: 2 })
  const viewer = fakePlayer({ position: 0, phase: 2 })
  const first = createPlaybackSync({ now: () => 9_000_000 })
  const second = createPlaybackSync({ now: () => 800 })
  first.recordClockSample(8_999_920, 9_000_000, EPOCH + 1960)
  second.recordClockSample(580, 800, EPOCH + 1890)

  for (const [sync, player] of [[first, host], [second, viewer]]) {
    sync.receive(state())
    sync.attach(player)
    sync.tick()
    expect(player.playVideo).toHaveBeenCalledTimes(1)
    expect(player.getCurrentTime()).toBeCloseTo(12)
  }
  expect(host.getCurrentTime() - viewer.getCurrentTime()).toBe(0)
})

test("a participant five seconds behind corrects once and tolerates small drift", () => {
  let local = 1000
  const player = fakePlayer({ position: 5 })
  const sync = makeSync(() => local, EPOCH)
  sync.attach(player)
  sync.receive(state())
  const before = expectedPosition(state(), EPOCH) - player.getCurrentTime()
  expect(sync.tick().status).toBe("Correcting drift")
  const after = expectedPosition(state(), EPOCH) - player.getCurrentTime()
  expect({ before, after }).toEqual({ before: 5, after: 0 })
  expect(player.seekTo).toHaveBeenCalledExactlyOnceWith(10, true)

  local += 1000
  player.setPosition(10.7)
  expect(sync.tick().status).toBe("Synchronized")
  expect(player.seekTo).toHaveBeenCalledTimes(1)
  player.setPosition(6)
  expect(sync.tick().status).toBe("Correcting drift")
  expect(player.seekTo).toHaveBeenCalledTimes(1)
})

test("a late join waits for its clock sample and catches up after buffering", () => {
  let local = 9000
  const sync = createPlaybackSync({ now: () => local })
  const player = fakePlayer({ position: 0, phase: 3 })
  sync.receive(state())
  sync.attach(player)
  expect(sync.tick().status).toBe("Measuring server time")
  sync.recordClockSample(8900, 9000, EPOCH + 4950)
  expect(sync.tick().status).toBe("Buffering")
  sync.receive(state({ currentTime: 40, updatedAt: EPOCH + 6000, version: 2 }))
  local += 2000
  expect(sync.tick().status).toBe("Buffering")
  expect(player.seekTo).not.toHaveBeenCalled()

  player.setPhase(1)
  sync.tick()
  expect(player.seekTo).toHaveBeenCalledExactlyOnceWith(41, true)
})

test("the latest of rapid snapshots cues the right video and rejects stale versions", () => {
  const sync = makeSync(() => 1000, EPOCH)
  const player = fakePlayer({ phase: 2 })
  sync.receive(state({ version: 1 }))
  sync.receive(state({ videoId: "abcdefghijk", version: 2 }))
  sync.receive(state({ videoId: NEXT_VIDEO, currentTime: 40, isPlaying: false, version: 4 }))
  expect(sync.receive(state({ version: 3 }))).toBe(false)
  expect(sync.receive(state({ version: 4 }))).toBe(false)
  sync.attach(player)
  sync.tick()
  expect(player.cueVideoById).toHaveBeenCalledExactlyOnceWith(NEXT_VIDEO, 40)

  sync.receive(state({ version: 2 }), true)
  sync.tick()
  expect(player.cueVideoById).toHaveBeenCalledTimes(1)
  expect(sync.getVideoId()).toBe(NEXT_VIDEO)
})

test("native changes resynchronize locally and restore the supported room speed", () => {
  let local = 1000
  const sync = makeSync(() => local, EPOCH)
  const player = fakePlayer({ position: 10, phase: 2, rate: 0.5 })
  sync.receive(state({ playbackRate: 1.5 }))
  sync.attach(player)
  sync.tick()
  expect(player.playVideo).toHaveBeenCalledTimes(1)
  expect(player.setPlaybackRate).toHaveBeenCalledExactlyOnceWith(1.5)

  local += 1000
  sync.receive(state({ playbackRate: 1.5, currentTime: 11.5, isPlaying: false, version: 2 }))
  player.setPosition(11.5)
  sync.tick()
  expect(player.pauseVideo).toHaveBeenCalledTimes(1)

  player.setVideo(NEXT_VIDEO)
  sync.tick()
  expect(player.cueVideoById).toHaveBeenCalledExactlyOnceWith(VIDEO, 11.5)
  sync.tick()
  expect(player.getPlaybackRate()).toBe(1.5)
})

test("an unsupported room rate falls back to normal speed and avoids small rate nudges", () => {
  const sync = makeSync(() => 1000, EPOCH)
  const player = fakePlayer({ position: 9.8, rates: [0.5, 1, 2], rate: 0.5 })
  sync.receive(state({ playbackRate: 1.5 }))
  sync.attach(player)
  expect(sync.tick().status).toBe("Room speed unavailable on this player")
  expect(player.setPlaybackRate).toHaveBeenCalledExactlyOnceWith(1)
  expect(player.seekTo).not.toHaveBeenCalled()
})

test("an ended video waits until the server seeks back into the playable timeline", () => {
  const sync = makeSync(() => 1000, EPOCH)
  const player = fakePlayer({ position: 120, phase: 0 })
  sync.receive(state({ currentTime: 121 }))
  sync.attach(player)
  expect(sync.tick().status).toBe("Video ended")
  expect(player.playVideo).not.toHaveBeenCalled()

  sync.receive(state({ currentTime: 30, version: 2 }))
  sync.tick()
  expect(player.seekTo).toHaveBeenCalledExactlyOnceWith(30, true)
  expect(player.playVideo).toHaveBeenCalledTimes(1)
})

test("only the current playing video can report its natural end near the projected end time", () => {
  const sync = makeSync(() => 1000, EPOCH)
  const player = fakePlayer({ position: 119.9, phase: 1 })
  sync.attach(player)
  sync.receive(state({ currentTime: 121 }))
  expect(sync.tick().endedDuration).toBeUndefined()
  expect(player.pauseVideo).not.toHaveBeenCalled()

  player.setPhase(0)
  player.setPosition(120)
  expect(sync.tick()).toMatchObject({ videoId: VIDEO, version: 1, endedDuration: 120 })
  sync.receive(state({ isPlaying: false, currentTime: 120, version: 2 }))
  expect(sync.tick().endedDuration).toBeUndefined()
  sync.receive(state({ videoId: NEXT_VIDEO, currentTime: 121, version: 3 }))
  expect(sync.tick().endedDuration).toBeUndefined()
  sync.tick()

  player.setPhase(0)
  player.setPosition(120)
  sync.receive(state({ videoId: NEXT_VIDEO, currentTime: 30, version: 4 }))
  expect(sync.tick().endedDuration).toBeUndefined()
})

test("a room sync waits to start a cued video until the player is visible", () => {
  const sync = makeSync(() => 1000, EPOCH)
  const player = fakePlayer({ phase: 5 })
  sync.attach(player)
  sync.receive(state())
  sync.setPlayerVisible(false)
  expect(sync.tick().status).toBe("Show the player to start playback")
  expect(player.playVideo).not.toHaveBeenCalled()
  expect(player.seekTo).not.toHaveBeenCalled()
  sync.setPlayerVisible(true)
  sync.tick()
  expect(player.playVideo).toHaveBeenCalledTimes(1)
})

test("a loaded unstarted player starts without waiting for a cued event", () => {
  const sync = makeSync(() => 1000, EPOCH)
  const player = fakePlayer({ phase: -1, position: 0 })
  sync.attach(player)
  sync.receive(state())
  expect(sync.tick().status).toBe("Waiting for playback")
  expect(player.playVideo).toHaveBeenCalledTimes(1)
  expect(player.cueVideoById).not.toHaveBeenCalled()
  sync.tick()
  expect(player.seekTo).toHaveBeenCalledExactlyOnceWith(10, true)
})

test("starts a cued video before requiring a readable playback position", () => {
  const sync = makeSync(() => 1000, EPOCH)
  const player = fakePlayer({ phase: 5, position: NaN })
  sync.attach(player)
  sync.receive(state())
  expect(sync.tick().status).toBe("Waiting for playback")
  expect(player.playVideo).toHaveBeenCalledTimes(1)
  expect(player.seekTo).not.toHaveBeenCalled()
  player.setPosition(0)
  sync.tick()
  expect(player.seekTo).toHaveBeenCalledExactlyOnceWith(10, true)
})

test("an unstarted paused room keeps its requested position without starting playback", () => {
  const sync = makeSync(() => 1000, EPOCH)
  const player = fakePlayer({ phase: -1 })
  player.cueVideoById.mockImplementation(() => {})
  sync.attach(player)
  sync.receive(state({ isPlaying: false }))
  expect(sync.tick().status).toBe("Room paused")
  sync.tick()
  expect(player.cueVideoById).toHaveBeenCalledExactlyOnceWith(VIDEO, 10)
  expect(player.playVideo).not.toHaveBeenCalled()
})

test("an unstarted player that ignores play exposes a manual recovery instead of repeatedly starting", () => {
  let local = 1000
  const sync = makeSync(() => local, EPOCH)
  const player = fakePlayer({ phase: -1 })
  player.playVideo.mockImplementationOnce(() => {})
  sync.attach(player)
  sync.receive(state())
  sync.tick()
  local += 6000
  expect(sync.tick()).toMatchObject({ status: "Playback needs your input", autoplayBlocked: true })
  expect(player.playVideo).toHaveBeenCalledTimes(1)
  sync.allowPlayback()
  expect(player.playVideo).toHaveBeenCalledTimes(2)
  sync.tick()
  expect(player.seekTo).toHaveBeenCalledExactlyOnceWith(16, true)
})

test.each([-1, 3])("shows the autoplay prompt in player state %s", phase => {
  const sync = makeSync(() => 1000, EPOCH)
  const player = fakePlayer({ phase })
  sync.attach(player)
  sync.receive(state())
  sync.markAutoplayBlocked()
  expect(sync.tick()).toMatchObject({ status: "Playback blocked", autoplayBlocked: true })
  expect(player.playVideo).not.toHaveBeenCalled()
  sync.allowPlayback()
  expect(player.playVideo).toHaveBeenCalledTimes(1)
})

test("prolonged buffering can be recovered with an explicit synchronization request", () => {
  let local = 1000
  const sync = makeSync(() => local, EPOCH)
  const player = fakePlayer({ phase: 3 })
  sync.attach(player)
  sync.receive(state())
  expect(sync.tick().status).toBe("Buffering")
  local += 11000
  expect(sync.tick()).toMatchObject({ status: "Still buffering. Try Sync Now.", autoplayBlocked: true })
  expect(player.cueVideoById).not.toHaveBeenCalled()
  sync.receive(state(), true)
  expect(sync.tick().status).toBe("Loading room video")
  expect(player.cueVideoById).toHaveBeenCalledExactlyOnceWith(VIDEO, 21)
  sync.tick()
  expect(player.playVideo).toHaveBeenCalledTimes(1)
})
