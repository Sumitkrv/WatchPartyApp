import { useEffect, useState } from "react"
import { LuArrowDown, LuArrowUp, LuFilm, LuListVideo, LuPlus, LuSkipForward, LuTrash2 } from "react-icons/lu"
import { requestRoom } from "../roomRequests"
import { socket } from "../socket"
import { parseYouTubeVideoId } from "../youtube/videoId"
import { Button, ConfirmDialog, Input, Notice, Status } from "./ui"

function VideoThumbnail({ videoId }) {
  const [failed, setFailed] = useState(false)
  return failed ? (
    <span aria-hidden="true" className="grid aspect-video w-[4.5rem] shrink-0 place-items-center rounded-md bg-raised text-muted"><LuFilm className="size-4" /></span>
  ) : (
    <img
      src={"https://i.ytimg.com/vi/" + videoId + "/mqdefault.jpg"}
      alt=""
      loading="lazy"
      className="aspect-video w-[4.5rem] shrink-0 rounded-md bg-raised object-cover"
      onError={() => setFailed(true)}
    />
  )
}

function QueueItem({ roomId, item, username, connected, children }) {
  const [title, setTitle] = useState(null)

  useEffect(() => {
    if (!connected || !socket.connected) return
    let active = true
    void requestRoom("get-queue-video-title", { roomId, itemId: item.id }).then(result => {
      if (active && result.ok && result.title) setTitle(result.title)
    })
    return () => { active = false }
  }, [connected, roomId, item.id])

  return (
    <li className="rounded-lg border border-edge bg-canvas/65 p-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <VideoThumbnail videoId={item.videoId} />
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-semibold">{title ?? item.videoId}</p>
          {username && <p className="mt-0.5 break-words text-xs text-muted">Added by {username}</p>}
        </div>
      </div>
      {children}
    </li>
  )
}

export default function VideoQueue({ roomId, queue, users, role, connected, videoId, playbackVersion, isPlaying, videoError }) {
  const [input, setInput] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(null)
  const [removeItem, setRemoveItem] = useState(null)
  const { items, version, capacity } = queue
  const editable = connected && !pending
  const isHost = role === "host"

  async function request(event, payload) {
    if (!editable || !socket.connected) return false
    setPending(true)
    setError(null)
    try {
      const result = await requestRoom(event, { roomId, ...payload })
      if (!result.ok) setError(result.error.message)
      return result.ok
    } finally {
      setPending(false)
    }
  }

  async function addVideo(event) {
    event.preventDefault()
    const queuedVideoId = parseYouTubeVideoId(input)
    if (!queuedVideoId) {
      setError("Enter a valid YouTube link or video ID.")
      return
    }
    if (await request("add-queue-video", { videoId: queuedVideoId })) setInput("")
  }

  function move(itemId, toIndex) {
    void request("move-queue-video", { itemId, toIndex, queueVersion: version })
  }

  return (
    <section aria-label="Video queue" className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex flex-wrap items-center gap-2 font-semibold">Video queue <span className="rounded-md bg-raised px-1.5 py-0.5 text-xs font-medium text-muted">{items.length}/{capacity}</span></h2>
        {isHost && (
          <Button
            disabled={!editable || !items.length || playbackVersion === undefined}
            onClick={() => request("skip-video", { videoId, version: playbackVersion, queueVersion: version })}
          >
            <LuSkipForward aria-hidden="true" /> Skip current video
          </Button>
        )}
      </div>
      {videoId && (
        <div className="flex items-center gap-2.5 rounded-xl border border-accent/30 bg-[#211a34] p-2.5">
          <VideoThumbnail key={videoId} videoId={videoId} />
          <div className="min-w-0 space-y-1">
            <Status tone={isPlaying && !videoError ? "connected" : "neutral"}>{isPlaying && !videoError ? "Now playing" : "Current video"}</Status>
            <p className="break-words text-xs text-muted">{videoId}</p>
          </div>
        </div>
      )}
      {isHost && videoError && items.length > 0 && <p className="text-sm text-muted">Use Skip current video to play the next queued video.</p>}
      {removeItem && (
        <ConfirmDialog title="Remove queued video?" description="This video will be removed from the shared queue." action="Remove from queue"
          onCancel={() => setRemoveItem(null)}
          onConfirm={() => {
            void request("remove-queue-video", { itemId: removeItem })
            setRemoveItem(null)
          }}
        />
      )}
      {items.length ? (
        <ol className="max-h-96 space-y-2 overflow-y-auto overscroll-contain" aria-label="Queued videos">
          {items.map((item, index) => (
            <QueueItem key={item.id} roomId={roomId} item={item} username={users.find(user => user.id === item.addedBy)?.name} connected={connected}>
              {isHost && (
                <div className="mt-1 flex justify-end gap-1">
                  <Button variant="quiet" iconOnly aria-label={`Move video ${index + 1} up`} disabled={!editable || index === 0} onClick={() => move(item.id, index - 1)}><LuArrowUp aria-hidden="true" /></Button>
                  <Button variant="quiet" iconOnly aria-label={`Move video ${index + 1} down`} disabled={!editable || index === items.length - 1} onClick={() => move(item.id, index + 1)}><LuArrowDown aria-hidden="true" /></Button>
                  <Button variant="quiet" iconOnly aria-label={`Remove video ${index + 1}`} disabled={!editable} onClick={() => setRemoveItem(item.id)}><LuTrash2 aria-hidden="true" /></Button>
                </div>
              )}
            </QueueItem>
          ))}
        </ol>
      ) : (
        <div className="flex items-start gap-3 rounded-xl border border-dashed border-edge p-3 text-sm">
          <LuListVideo aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-accent" />
          <div><p className="font-semibold">The queue is empty.</p><p className="mt-0.5 text-muted">Add a YouTube video to pick what plays next.</p></div>
        </div>
      )}
      <form className="flex flex-wrap gap-2" onSubmit={addVideo}>
        <Input
          className="flex-1 basis-32"
          aria-label="YouTube link or video ID to queue"
          placeholder="YouTube link or video ID"
          disabled={!connected || items.length >= capacity}
          value={input}
          onChange={event => setInput(event.target.value)}
        />
        <Button type="submit" variant="primary" disabled={!editable || !input.trim() || items.length >= capacity}>
          <LuPlus aria-hidden="true" /> Add to queue
        </Button>
      </form>
      {error && <Notice>{error}</Notice>}
    </section>
  )
}
