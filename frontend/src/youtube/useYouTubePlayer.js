import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { loadYouTubeApi } from "./loadYouTubeApi"
import { createPlaybackSync } from "./playbackSync"
import { SYNC_CONFIG } from "./playbackTiming"
import { parseYouTubeVideoId } from "./videoId"

const PLAYER_TIMEOUT_MS = 15000
const INITIAL_VIEW = { status: "Waiting for room playback", rates: [], playbackRate: 1 }

const VIDEO_ERRORS = {
  2: "YouTube could not load this video ID. Try a different video.",
  5: "The embedded player could not play this video. Try a different video.",
  100: "This YouTube video is unavailable or private. Try a different video.",
  101: "This YouTube video cannot be played in an embedded player. Try a different video.",
  150: "This YouTube video cannot be played in an embedded player. Try a different video.",
  153: "YouTube could not verify this page. Reload the page or try another browser."
}

export function useYouTubePlayer(enabled) {
  const containerRef = useRef(null)
  const [sync] = useState(() => createPlaybackSync())
  const [isReady, setIsReady] = useState(false)
  const [view, setView] = useState(INITIAL_VIEW)
  const [initializationError, setInitializationError] = useState(null)
  const [playbackError, setPlaybackError] = useState(null)

  const refresh = useCallback(() => {
    const next = sync.tick()
    setView(previous => (
      next.status === previous.status && next.playbackRate === previous.playbackRate &&
      next.videoId === previous.videoId && next.version === previous.version && next.endedDuration === previous.endedDuration &&
      next.isPlaying === previous.isPlaying &&
      next.autoplayBlocked === previous.autoplayBlocked && next.rates.join(",") === previous.rates.join(",")
        ? previous
        : next
    ))
  }, [sync])

  const applyPlayback = useCallback((state, force = false) => {
    const previousVideo = sync.getVideoId()
    if (!sync.receive(state, force)) return
    if (force || sync.getVideoId() !== previousVideo) setPlaybackError(null)
    refresh()
  }, [refresh, sync])

  const recordClock = useCallback((sentAt, receivedAt, serverTime) => {
    if (sync.recordClockSample(sentAt, receivedAt, serverTime)) refresh()
  }, [refresh, sync])

  const resumeLocalPlayback = useCallback(() => {
    sync.allowPlayback()
    refresh()
  }, [refresh, sync])

  useEffect(() => {
    const container = containerRef.current
    if (!enabled || !container) return

    let disposed = false
    let player
    let readyTimeout
    let driftInterval
    let playerInView = typeof IntersectionObserver === "undefined"
    const observer = !playerInView ? new IntersectionObserver(([entry]) => {
      playerInView = entry.isIntersecting && entry.intersectionRatio > 0.5
      updateVisibility()
    }, { threshold: [0, 0.5001] }) : null

    function updateVisibility() {
      if (disposed) return
      sync.setPlayerVisible(playerInView && document.visibilityState !== "hidden")
      refresh()
    }

    observer?.observe(container)
    document.addEventListener("visibilitychange", updateVisibility)
    updateVisibility()

    function scheduleRefresh() {
      queueMicrotask(() => {
        if (!disposed) refresh()
      })
    }

    loadYouTubeApi().then(api => {
      if (disposed) return
      setIsReady(false)
      setInitializationError(null)
      setPlaybackError(null)

      // YouTube replaces this child with an iframe. React retains the outer container.
      const mountPoint = document.createElement("div")
      container.append(mountPoint)
      readyTimeout = window.setTimeout(() => {
        setInitializationError("The YouTube player did not become ready. Reload the page to try again.")
      }, PLAYER_TIMEOUT_MS)

      try {
        player = new api.Player(mountPoint, {
          height: "100%",
          width: "100%",
          playerVars: { origin: window.location.origin, playsinline: 1 },
          events: {
            onReady({ target }) {
              if (disposed) return
              window.clearTimeout(readyTimeout)
              window.clearInterval(driftInterval)
              sync.attach(target)
              setInitializationError(null)
              setIsReady(true)
              refresh()
              driftInterval = window.setInterval(refresh, SYNC_CONFIG.intervalMs)
            },
            onError({ data, target }) {
              if (disposed) return
              const videoId = parseYouTubeVideoId(target?.getVideoUrl())
              if (videoId && videoId !== sync.getVideoId()) return
              sync.markVideoError()
              setPlaybackError(VIDEO_ERRORS[data] ?? "YouTube could not play this video. Try a different video.")
              scheduleRefresh()
            },
            onAutoplayBlocked() {
              if (disposed) return
              sync.markAutoplayBlocked()
              scheduleRefresh()
            },
            onStateChange: scheduleRefresh,
            onPlaybackRateChange: scheduleRefresh
          }
        })
      } catch {
        window.clearTimeout(readyTimeout)
        container.replaceChildren()
        setInitializationError("Could not start the YouTube player. Reload the page to try again.")
      }
    }, error => {
      if (!disposed) setInitializationError(error.message + " Reload the page to try again.")
    })

    return () => {
      disposed = true
      window.clearTimeout(readyTimeout)
      window.clearInterval(driftInterval)
      observer?.disconnect()
      document.removeEventListener("visibilitychange", updateVisibility)
      sync.attach(null)
      player?.destroy()
      container.replaceChildren()
    }
  }, [enabled, refresh, sync])

  return useMemo(() => ({
    containerRef,
    isReady,
    error: initializationError ?? playbackError,
    view,
    applyPlayback,
    recordClock,
    resumeLocalPlayback
  }), [isReady, initializationError, playbackError, view, applyPlayback, recordClock, resumeLocalPlayback])
}
