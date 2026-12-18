import { memo, useState } from "react"
import { LuCirclePlay, LuLink, LuPause, LuPlay, LuRefreshCw } from "react-icons/lu"
import { parseYouTubeVideoId } from "../youtube/videoId"
import { Button, Card, Input, Notice, Status } from "./ui"

export default memo(function VideoPlayer({ player, role, controlsEnabled, onAction, onSync }) {
  const { containerRef, isReady, error, view, resumeLocalPlayback } = player
  const [url, setUrl] = useState("")
  const [inputError, setInputError] = useState(null)
  const [seconds, setSeconds] = useState("")
  const canPlay = role === "host" || role === "moderator"

  function submitVideo(event) {
    event.preventDefault()
    if (!controlsEnabled) return
    const videoId = parseYouTubeVideoId(url)
    if (!videoId) {
      setInputError("Enter a valid YouTube video link or 11-character video ID.")
      return
    }
    onAction("change-video", { videoId })
    setUrl("")
    setInputError(null)
  }

  return (
    <Card aria-label="Room playback">
      <div ref={containerRef} className="player-viewport" />
      <div className="space-y-4 p-3.5 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <LuCirclePlay aria-hidden="true" className="hidden size-5 shrink-0 text-accent sm:block" />
            <h2 className="text-sm font-semibold">Room playback</h2>
            {isReady && <Status announce tone={error ? "error" : view.status === "Synchronized" ? "connected" : "waiting"}>{view.status}</Status>}
            {!isReady && !error && <Status announce tone="waiting">Loading the YouTube player…</Status>}
          </div>
          <Button disabled={!controlsEnabled} onClick={onSync}><LuRefreshCw aria-hidden="true" /> Sync Now</Button>
        </div>
        {error && <Notice>{error}</Notice>}
        {view.autoplayBlocked && (
          <Button variant="primary" onClick={resumeLocalPlayback}><LuPlay aria-hidden="true" /> Click to start playback</Button>
        )}

        {canPlay && (
          <fieldset disabled={!controlsEnabled} className="flex min-w-0 flex-wrap items-center gap-2 border-t border-edge pt-3.5">
            <legend className="sr-only">Shared playback controls</legend>
            <Button variant="primary" disabled={!controlsEnabled} onClick={() => onAction("play")}><LuPlay aria-hidden="true" /> Play</Button>
            <Button disabled={!controlsEnabled} onClick={() => onAction("pause")}><LuPause aria-hidden="true" /> Pause</Button>
            <form className="flex max-w-full items-center gap-2 sm:ml-1" onSubmit={event => {
              event.preventDefault()
              if (controlsEnabled && seconds !== "") onAction("seek", { seconds: Number(seconds) })
            }}>
              <Input aria-label="Seek position in seconds" className="w-24" type="number" min="0" max="86400" step="any" placeholder="Seconds" required value={seconds} onChange={event => setSeconds(event.target.value)} />
              <Button type="submit">Seek</Button>
            </form>
            {role === "host" && view.rates.length > 0 && (
              <label className="flex min-w-0 items-center gap-2 text-xs text-muted xl:ml-auto">
                Playback speed
                <select className="input w-auto" disabled={!controlsEnabled} value={view.playbackRate} onChange={event => onAction("set-playback-rate", { playbackRate: Number(event.target.value) })}>
                  {!view.rates.includes(view.playbackRate) && <option value={view.playbackRate} disabled>{view.playbackRate}× (unavailable)</option>}
                  {view.rates.map(rate => <option value={rate} key={rate}>{rate}×</option>)}
                </select>
              </label>
            )}
          </fieldset>
        )}

        {role === "host" && (
          <form className="space-y-2.5 border-t border-edge pt-3.5" onSubmit={submitVideo}>
            <label className="flex items-center gap-2 text-sm font-medium" htmlFor="playback-video"><LuLink aria-hidden="true" className="size-4 text-accent" /> Load a YouTube video</label>
            <div className="flex flex-wrap gap-2">
              <Input
                id="playback-video"
                className="flex-1 basis-40"
                aria-label="YouTube link or video ID"
                aria-invalid={Boolean(inputError)}
                aria-describedby={inputError ? "playback-input-error" : undefined}
                placeholder="Paste a YouTube link or video ID"
                disabled={!controlsEnabled}
                value={url}
                onChange={event => {
                  setUrl(event.target.value)
                  setInputError(null)
                }}
              />
              <Button type="submit" disabled={!controlsEnabled}>Change Video</Button>
            </div>
            {inputError && <Notice id="playback-input-error">{inputError}</Notice>}
          </form>
        )}
      </div>
    </Card>
  )
})
