import { createClockEstimator, expectedPosition, isPlaybackState, ROOM_PLAYBACK_RATES, SYNC_CONFIG } from "./playbackTiming"
import { parseYouTubeVideoId } from "./videoId"

const UNSTARTED = -1
const ENDED = 0
const PLAYING = 1
const PAUSED = 2
const BUFFERING = 3
const CUED = 5
const VIDEO_LOAD_TIMEOUT_MS = 8000
const PLAY_START_TIMEOUT_MS = 5000
const BUFFERING_TIMEOUT_MS = 10000
const MANUAL_THRESHOLD_SECONDS = 0.05
const END_WINDOW_SECONDS = 0.25

export function createPlaybackSync({ now = () => performance.now(), config = SYNC_CONFIG } = {}) {
  const clock = createClockEstimator()
  let player
  let latest
  let cue
  let autoplayBlocked = false
  let videoError = false
  let playerVisible = true
  let manualSync = false
  let appliedVersion = -1
  let lastSeekAt = -Infinity
  let lastRateAt = -Infinity
  let lastMode = { at: -Infinity }
  let playRequestedAt
  let bufferingSince

  function receive(state, force = false) {
    if (!isPlaybackState(state)) return false
    if (latest && state.version <= latest.version && !force) return false

    if (!latest || state.version > latest.version) {
      if (latest?.videoId !== state.videoId) {
        cue = undefined
        videoError = false
        autoplayBlocked = false
        lastRateAt = -Infinity
        lastMode = { at: -Infinity }
        playRequestedAt = undefined
        bufferingSince = undefined
      }
      latest = state
      if (!state.isPlaying) {
        autoplayBlocked = false
        playRequestedAt = undefined
      }
    }

    if (force) {
      manualSync = true
      playRequestedAt = undefined
      if (videoError) cue = undefined
      videoError = false
    }
    return true
  }

  function attach(nextPlayer) {
    player = nextPlayer
    cue = undefined
    appliedVersion = -1
    lastSeekAt = -Infinity
    lastRateAt = -Infinity
    lastMode = { at: -Infinity }
    playRequestedAt = undefined
    bufferingSince = undefined
    autoplayBlocked = false
    videoError = false
  }

  function cueVideo(position, localTime) {
    cue = { id: latest.videoId, position, at: localTime, pending: true }
    lastRateAt = -Infinity
    lastMode = { at: -Infinity }
    playRequestedAt = undefined
    bufferingSince = undefined
    player.cueVideoById(latest.videoId, position)
  }

  function requestMode(playing, localTime) {
    // A pending play request must be allowed to reach PLAYING or BUFFERING.
    if (playing && playRequestedAt !== undefined) return
    if (lastMode.playing === playing && localTime - lastMode.at < config.seekCooldownMs) return
    lastMode = { playing, at: localTime }
    if (playing) {
      playRequestedAt = localTime
      player.playVideo()
    } else {
      playRequestedAt = undefined
      player.pauseVideo()
    }
  }

  function tick() {
    const view = {
      status: "Waiting for room playback", rates: [], playbackRate: latest?.playbackRate ?? 1,
      videoId: latest?.videoId, version: latest?.version, isPlaying: Boolean(latest?.isPlaying)
    }
    if (!latest || !player) return view
    if (videoError) return { ...view, status: "Video unavailable" }

    const localTime = now()
    const serverTime = clock.estimate(localTime)
    if (latest.isPlaying && serverTime === null) return { ...view, status: "Measuring server time" }

    const videoId = parseYouTubeVideoId(player.getVideoUrl())
    const phase = player.getPlayerState()
    const loadingRequestedVideo = !videoId && phase === BUFFERING && cue?.id === latest.videoId
    if (videoId !== latest.videoId && !loadingRequestedVideo) {
      if (cue?.id !== latest.videoId || !cue.pending) {
        cueVideo(expectedPosition(latest, serverTime), localTime)
      } else if (localTime - cue.at >= VIDEO_LOAD_TIMEOUT_MS) {
        videoError = true
        return { ...view, status: "Video did not load. Try Sync Now." }
      }
      return { ...view, status: "Loading room video" }
    }

    if (phase === PLAYING) {
      autoplayBlocked = false
      playRequestedAt = undefined
    }
    if (phase !== BUFFERING) bufferingSince = undefined
    // Browsers can block playback while the iframe is still unstarted or buffering.
    if (latest.isPlaying && autoplayBlocked) return { ...view, status: "Playback blocked", autoplayBlocked: true }

    if (phase === BUFFERING) {
      bufferingSince ??= localTime
      if (!latest.isPlaying) requestMode(false, localTime)
      const stalled = localTime - bufferingSince >= BUFFERING_TIMEOUT_MS
      if (stalled && manualSync) {
        manualSync = false
        cueVideo(expectedPosition(latest, serverTime, player.getDuration()), localTime)
        return { ...view, status: "Loading room video" }
      }
      if (stalled) return { ...view, status: "Still buffering. Try Sync Now.", autoplayBlocked: latest.isPlaying }
      return { ...view, status: "Buffering" }
    }

    if (phase === UNSTARTED || (phase === CUED && latest.isPlaying)) {
      // YouTube may expose the correct video and its poster before emitting CUED.
      // Waiting for CUED in that situation can prevent playback from ever starting.
      if (!latest.isPlaying) {
        const position = expectedPosition(latest, serverTime)
        if (cue?.id !== videoId || Math.abs(cue.position - position) > config.pausedThreshold) {
          cueVideo(position, localTime)
        }
        manualSync = false
        return { ...view, status: "Room paused" }
      }
      if (!playerVisible) return { ...view, status: "Show the player to start playback" }
      if (playRequestedAt !== undefined && localTime - playRequestedAt >= PLAY_START_TIMEOUT_MS) {
        return { ...view, status: "Playback needs your input", autoplayBlocked: true }
      }
      requestMode(true, localTime)
      return { ...view, status: "Waiting for playback" }
    }
    if (cue) cue.pending = false

    const duration = player.getDuration()
    const expected = expectedPosition(latest, serverTime, duration)
    const actual = phase === CUED && cue?.id === videoId ? cue.position : player.getCurrentTime()
    if (!Number.isFinite(actual)) return { ...view, status: "Waiting for playback position" }

    const rates = player.getAvailablePlaybackRates().filter(rate => ROOM_PLAYBACK_RATES.includes(rate))
    view.rates = rates
    const hasDuration = Number.isFinite(duration) && duration > 0
    const atEnd = hasDuration && expected >= duration
    if (latest.isPlaying && phase === ENDED && hasDuration && duration - expected <= END_WINDOW_SECONDS) {
      return { ...view, status: "Video ended", endedDuration: duration }
    }
    if (latest.isPlaying && phase !== PLAYING && !playerVisible) return { ...view, status: "Show the player to start playback" }
    if (latest.isPlaying && phase !== PLAYING && playRequestedAt !== undefined) {
      if (localTime - playRequestedAt >= PLAY_START_TIMEOUT_MS) {
        return { ...view, status: "Playback needs your input", autoplayBlocked: true }
      }
      return { ...view, status: "Waiting for playback" }
    }
    const rateSupported = rates.includes(latest.playbackRate)
    const intendedRate = rateSupported ? latest.playbackRate : 1
    const rateMismatch = player.getPlaybackRate() !== intendedRate
    const newVersion = appliedVersion !== latest.version
    const force = manualSync
    if (rateMismatch && (newVersion || force || localTime - lastRateAt >= config.seekCooldownMs)) {
      lastRateAt = localTime
      player.setPlaybackRate(intendedRate)
    }

    const threshold = force ? MANUAL_THRESHOLD_SECONDS :
      latest.isPlaying ? config.playingThreshold : config.pausedThreshold
    // Let the iframe reach its natural end. Seeking exactly to the duration may prevent ENDED.
    const target = latest.isPlaying && atEnd ? Math.max(0, duration - END_WINDOW_SECONDS) : expected
    const drift = Math.abs(actual - target)
    const shouldPlay = latest.isPlaying
    if (drift > threshold && (force || newVersion || localTime - lastSeekAt >= config.seekCooldownMs)) {
      lastSeekAt = localTime
      manualSync = false
      appliedVersion = latest.version
      if (!shouldPlay && phase !== PAUSED) {
        if (phase === PLAYING) requestMode(false, localTime)
        cueVideo(target, localTime)
      } else {
        player.seekTo(target, true)
        if (shouldPlay && phase !== PLAYING) requestMode(true, localTime)
      }
      return { ...view, status: "Correcting drift" }
    }

    manualSync = false
    appliedVersion = latest.version

    if (shouldPlay && phase !== PLAYING) {
      requestMode(true, localTime)
      return { ...view, status: "Waiting for playback" }
    }
    if (!shouldPlay && phase === PLAYING) {
      requestMode(false, localTime)
      return { ...view, status: "Correcting drift" }
    }
    if (atEnd && phase === ENDED) return { ...view, status: "Video ended" }
    if (!rateSupported) return { ...view, status: "Room speed unavailable on this player" }
    if (drift > threshold || rateMismatch) return { ...view, status: "Correcting drift" }

    return { ...view, status: "Synchronized" }
  }

  function allowPlayback() {
    autoplayBlocked = false
    lastMode = { at: -Infinity }
    playRequestedAt = undefined
    bufferingSince = undefined
    manualSync = true
    // Call from the actual button click, rather than waiting for a periodic tick.
    if (player && latest?.isPlaying && parseYouTubeVideoId(player.getVideoUrl()) === latest.videoId) {
      requestMode(true, now())
    }
  }

  return {
    attach,
    setPlayerVisible: visible => { playerVisible = visible },
    receive,
    tick,
    recordClockSample: clock.record,
    allowPlayback,
    markAutoplayBlocked: () => { autoplayBlocked = Boolean(latest?.isPlaying) },
    markVideoError: () => { videoError = true },
    getVideoId: () => latest?.videoId
  }
}
