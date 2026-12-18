const { appError: roomError } = require("./appErrors")
const { isYouTubeVideoId, isPlaybackPosition, isPlaybackDuration, isPlaybackRate, MAX_PLAYBACK_SECONDS } = require("./requestValidation")

const DEFAULT_VIDEO_ID = "dQw4w9WgXcQ"
const END_TOLERANCE_SECONDS = 0.5

function serverTime() {
  return performance.timeOrigin + performance.now()
}

function createPlaybackState(now = serverTime()) {
  return {
    videoId: DEFAULT_VIDEO_ID,
    isPlaying: false,
    currentTime: 0,
    updatedAt: now,
    playbackRate: 1,
    version: 0
  }
}

function expectedPosition(state, now) {
  const elapsedSeconds = state.isPlaying ? Math.max(0, now - state.updatedAt) / 1000 : 0
  return Math.min(MAX_PLAYBACK_SECONDS, state.currentTime + elapsedSeconds * state.playbackRate)
}

function transitionPlayback(state, action, payload, now = serverTime()) {
  const updatedAt = Math.max(now, state.updatedAt)
  const next = {
    ...state,
    currentTime: expectedPosition(state, updatedAt),
    updatedAt,
    version: state.version + 1
  }

  switch (action) {
    case "play":
      next.isPlaying = true
      break
    case "pause":
      next.isPlaying = false
      break
    case "seek":
      if (!isPlaybackPosition(payload?.seconds)) {
        return roomError("INVALID_POSITION", "Enter a playback time between 0 and 86,400 seconds.")
      }
      next.currentTime = payload.seconds
      break
    case "change-video":
      if (!isYouTubeVideoId(payload?.videoId)) {
        return roomError("INVALID_VIDEO", "Enter a valid 11-character YouTube video ID.")
      }
      Object.assign(next, { videoId: payload.videoId, isPlaying: true, currentTime: 0, playbackRate: 1 })
      break
    case "video-ended":
      if (!state.isPlaying) return roomError("STALE_PLAYBACK", "The room is no longer playing this video.")
      if (!isPlaybackDuration(payload?.duration)) {
        return roomError("INVALID_DURATION", "Enter a positive video duration of at most 86,400 seconds.")
      }
      if (next.currentTime < payload.duration - END_TOLERANCE_SECONDS) {
        return roomError("NOT_AT_VIDEO_END", "The room has not reached the end of this video.")
      }
      next.isPlaying = false
      next.currentTime = payload.duration
      break
    case "set-playback-rate":
      if (!isPlaybackRate(payload?.playbackRate)) {
        return roomError("INVALID_PLAYBACK_RATE", "Choose a supported room playback rate.")
      }
      next.playbackRate = payload.playbackRate
      break
    default:
      return roomError("INVALID_PLAYBACK_ACTION", "This playback action is not supported.")
  }

  return { ok: true, state: next }
}

module.exports = { createPlaybackState, expectedPosition, serverTime, transitionPlayback }
