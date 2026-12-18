const assert = require("node:assert/strict")
const { test } = require("node:test")
const { createPlaybackState, expectedPosition, transitionPlayback } = require("../playbackService")

test("server time advances playback and preserves the paused position on resume", () => {
  const initial = createPlaybackState(1000)
  const playing = transitionPlayback(initial, "play", {}, 2000).state
  const paused = transitionPlayback(playing, "pause", {}, 5500).state
  const resumed = transitionPlayback(paused, "play", {}, 10000).state

  assert.equal(expectedPosition(playing, 3000), 1)
  assert.equal(paused.currentTime, 3.5)
  assert.equal(expectedPosition(paused, 9000), 3.5)
  assert.equal(resumed.currentTime, 3.5)
  assert.equal(expectedPosition(resumed, 12000), 5.5)
  assert.deepEqual([initial, playing, paused, resumed].map(state => state.version), [0, 1, 2, 3])
})

test("rate changes preserve the current position and support later seeks", () => {
  const initial = transitionPlayback(createPlaybackState(1000), "play", {}, 1000).state
  const faster = transitionPlayback(initial, "set-playback-rate", { playbackRate: 2 }, 3000).state
  assert.equal(faster.currentTime, 2)
  assert.equal(expectedPosition(faster, 5000), 6)

  const seek = transitionPlayback(faster, "seek", { seconds: 35 }, 5500).state
  assert.equal(seek.currentTime, 35)
  assert.equal(seek.playbackRate, 2)
  assert.equal(seek.isPlaying, true)
  assert.equal(expectedPosition(seek, 4500), 35)
})

test("video changes reset time and speed while retaining the next version", () => {
  const initial = { ...createPlaybackState(1000), currentTime: 75, playbackRate: 2, version: 9 }
  const change = transitionPlayback(initial, "change-video", { videoId: "a_B-cD3EfG4" }, 1200)
  assert.deepEqual(change.state, {
    videoId: "a_B-cD3EfG4", isPlaying: true, currentTime: 0, updatedAt: 1200, playbackRate: 1, version: 10
  })
})

test("invalid payloads leave the supplied state intact", () => {
  const initial = Object.freeze(createPlaybackState(1000))
  assert.equal(transitionPlayback(initial, "seek", { seconds: Infinity }).error.code, "INVALID_POSITION")
  assert.equal(transitionPlayback(initial, "change-video", { videoId: "wrong" }).error.code, "INVALID_VIDEO")
  assert.equal(transitionPlayback(initial, "set-playback-rate", { playbackRate: "2" }).error.code, "INVALID_PLAYBACK_RATE")
  assert.equal(initial.version, 0)
})
