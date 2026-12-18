import { isYouTubeVideoId } from "./videoId"

export const ROOM_PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

function positiveNumber(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}

export const SYNC_CONFIG = {
  intervalMs: positiveNumber(import.meta.env.VITE_SYNC_INTERVAL_MS, 1000),
  playingThreshold: positiveNumber(import.meta.env.VITE_SYNC_PLAYING_THRESHOLD_SECONDS, 0.75),
  pausedThreshold: positiveNumber(import.meta.env.VITE_SYNC_PAUSED_THRESHOLD_SECONDS, 0.25),
  seekCooldownMs: positiveNumber(import.meta.env.VITE_SYNC_SEEK_COOLDOWN_MS, 2000)
}

export function isPlaybackState(state) {
  return isYouTubeVideoId(state?.videoId) &&
    typeof state.isPlaying === "boolean" &&
    Number.isFinite(state.currentTime) && state.currentTime >= 0 &&
    Number.isFinite(state.updatedAt) &&
    ROOM_PLAYBACK_RATES.includes(state.playbackRate) &&
    Number.isSafeInteger(state.version) && state.version >= 0
}

export function expectedPosition(state, serverTime, duration = 0) {
  const elapsed = state.isPlaying ? Math.max(0, serverTime - state.updatedAt) / 1000 : 0
  const position = state.currentTime + elapsed * state.playbackRate
  return Number.isFinite(duration) && duration > 0 ? Math.min(position, duration) : position
}

export function createClockEstimator() {
  const samples = []

  function record(sentAt, receivedAt, serverTime) {
    const roundTrip = receivedAt - sentAt
    if (!Number.isFinite(roundTrip) || roundTrip < 0 || !Number.isFinite(serverTime)) return false

    samples.push({ roundTrip, offset: serverTime - (sentAt + receivedAt) / 2 })
    if (samples.length > 5) samples.shift()
    return true
  }

  function estimate(localTime) {
    let best
    for (const sample of samples) {
      if (!best || sample.roundTrip <= best.roundTrip) best = sample
    }
    return best ? localTime + best.offset : null
  }

  return { record, estimate }
}
