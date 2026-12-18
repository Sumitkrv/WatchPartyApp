import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { LuArrowDown, LuMessageCircle, LuSend } from "react-icons/lu"
import { requestRoom } from "../roomRequests"
import { socket } from "../socket"
import { Avatar, Button, Notice, RoleBadge } from "./ui"

const HISTORY_LIMIT = 100
const CONTENT_LIMIT = 500
const OUTBOX_LIMIT = 20
const EMOJIS = ["😀", "😂", "❤️", "👍", "🎉"]
const TIME_FORMAT = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })

function newMessageId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("")
}

export default function Chat({ roomId, userId, connected, connectionId, historyLimit = HISTORY_LIMIT, recoveredMessages, active = true, onUnreadChange }) {
  const [timeline, setTimeline] = useState({ messages: [], unread: 0 })
  const [outbox, setOutbox] = useState([])
  const [draft, setDraft] = useState("")
  const [historyError, setHistoryError] = useState(null)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyRetry, setHistoryRetry] = useState(0)
  const listRef = useRef(null)
  const followingRef = useRef(true)
  const visibleRef = useRef(active)
  const historyLoaded = useRef(false)
  const sending = useRef(new Set())

  const receiveMessages = useCallback((incoming, countUnread) => {
    if (!Array.isArray(incoming) || !incoming.length) return
    const following = followingRef.current && visibleRef.current
    setTimeline(previous => {
      const previousIds = new Set(previous.messages.map(message => message.id))
      const byId = new Map(previous.messages.map(message => [message.id, message]))
      for (const message of incoming) {
        if (byId.has(message.id)) continue
        byId.set(message.id, message)
      }
      if (byId.size === previous.messages.length) return previous
      const messages = [...byId.values()].sort((first, second) => first.sequence - second.sequence).slice(-historyLimit)
      const unread = countUnread && !following
        ? previous.unread + messages.filter(message => !previousIds.has(message.id) && message.senderId !== userId).length
        : previous.unread
      return { messages, unread }
    })

    const acknowledged = new Set(incoming.filter(message => message.senderId === userId).map(message => message.clientMessageId))
    if (acknowledged.size) setOutbox(previous => previous.filter(entry => !acknowledged.has(entry.clientMessageId)))
  }, [historyLimit, userId])

  useEffect(() => {
    if (!recoveredMessages) return
    // The same ordered merge handles live messages and snapshots after a Pub/Sub gap.
    receiveMessages(recoveredMessages, historyLoaded.current)
  }, [receiveMessages, recoveredMessages])

  useEffect(() => {
    function handleMessage(message, sourceRoomId) {
      if (sourceRoomId === roomId) receiveMessages([message], true)
    }
    socket.on("chat-message", handleMessage)
    return () => socket.off("chat-message", handleMessage)
  }, [roomId, receiveMessages])

  useEffect(() => {
    if (!connected || !connectionId || !socket.connected) return
    let active = true

    void requestRoom("get-chat-history", { roomId }).then(result => {
      if (!active) return
      setHistoryLoading(false)
      if (!result.ok) {
        setHistoryError(result.error.message)
        return
      }
      setHistoryError(null)
      receiveMessages(result.messages, historyLoaded.current)
      historyLoaded.current = true
    })

    return () => { active = false }
  }, [connected, connectionId, historyRetry, receiveMessages, roomId])

  useLayoutEffect(() => {
    visibleRef.current = active
    const list = listRef.current
    if (list && active && followingRef.current) list.scrollTop = list.scrollHeight
  }, [active, timeline.messages, outbox])

  useEffect(() => { onUnreadChange?.(timeline.unread) }, [onUnreadChange, timeline.unread])

  useEffect(() => {
    if (!active || !timeline.unread || !followingRef.current) return
    const frame = window.requestAnimationFrame(() => {
      if (followingRef.current) setTimeline(previous => ({ ...previous, unread: 0 }))
    })
    return () => window.cancelAnimationFrame(frame)
  }, [active, timeline.unread])

  function clearUnread() {
    setTimeline(previous => previous.unread ? { ...previous, unread: 0 } : previous)
  }

  function trackScroll(event) {
    const list = event.currentTarget
    followingRef.current = list.scrollHeight - list.clientHeight - list.scrollTop < 36
    if (followingRef.current) clearUnread()
  }

  function jumpToLatest() {
    followingRef.current = true
    listRef.current.scrollTop = listRef.current.scrollHeight
    clearUnread()
  }

  function discard(clientMessageId) {
    setOutbox(previous => previous.filter(entry => entry.clientMessageId !== clientMessageId))
  }

  async function send(entry) {
    const { clientMessageId, content } = entry
    if (!connected || !socket.connected || sending.current.has(clientMessageId)) return
    sending.current.add(clientMessageId)
    const pending = { clientMessageId, content, status: "sending" }
    setOutbox(previous => {
      if (previous.some(item => item.clientMessageId === clientMessageId)) {
        return previous.map(item => item.clientMessageId === clientMessageId ? pending : item)
      }
      return [...previous, pending]
    })

    const result = await requestRoom("send-chat-message", { roomId, clientMessageId, content })
    sending.current.delete(clientMessageId)
    if (result.ok) {
      if (result.message) receiveMessages([result.message], false)
      discard(clientMessageId)
    } else {
      setOutbox(previous => previous.map(item => item.clientMessageId === clientMessageId
        ? { ...item, status: "failed", error: result.error.message }
        : item))
    }
  }

  function sendDraft() {
    const content = draft.trim()
    if (!connected || !socket.connected || !content || content.length > CONTENT_LIMIT || outbox.length >= OUTBOX_LIMIT) return
    const clientMessageId = newMessageId()
    jumpToLatest()
    setDraft("")
    void send({ clientMessageId, content })
  }

  return (
    <section aria-label="Room chat" className="min-w-0">
      <div className="flex items-center gap-2 border-b border-edge px-4 py-3.5">
        <LuMessageCircle aria-hidden="true" className="size-4 text-accent" />
        <h2 className="text-sm font-semibold">Room chat</h2>
      </div>
      <ol
        ref={listRef}
        aria-label="Messages"
        tabIndex={0}
        className="h-[min(45dvh,22rem)] min-h-48 min-w-0 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 outline-offset-[-2px] sm:h-[22rem] lg:h-[clamp(20rem,47vh,33rem)]"
        onScroll={trackScroll}
      >
        {timeline.messages.length === 0 && outbox.length === 0 && (
          <li className="text-sm text-muted">
            {historyLoading && connected ? <><span className="sr-only">Loading chat history</span><span aria-hidden="true" className="skeleton h-4 w-2/3" /><span aria-hidden="true" className="skeleton mt-3 h-7 w-4/5" /></> : "No messages yet."}
          </li>
        )}
        {timeline.messages.map(message => {
          const ownMessage = message.senderId === userId
          const time = <time className="whitespace-nowrap" dateTime={new Date(message.timestamp).toISOString()}>{TIME_FORMAT.format(message.timestamp)}</time>
          if (message.type === "system") return (
            <li key={message.id} className="flex flex-wrap items-baseline gap-x-2 rounded-md bg-canvas/65 px-2.5 py-1.5 text-xs text-muted">
              <p className="min-w-0 break-words">{message.content}</p>{time}
            </li>
          )
          return (
            <li key={message.id} className={`flex min-w-0 items-start gap-2.5 ${ownMessage ? "flex-row-reverse" : ""}`}>
              <Avatar name={message.username} className="size-7" />
              <div className={`flex min-w-0 flex-col gap-1 ${ownMessage ? "items-end" : "items-start"}`}>
                <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-xs text-muted">
                  <span className="break-words font-semibold text-ink">{message.username}</span>
                  <RoleBadge role={message.role} />
                  {time}
                  {ownMessage && <span>Sent</span>}
                </div>
                <p className={`max-w-full whitespace-pre-wrap rounded-xl px-3 py-2 text-sm leading-relaxed [overflow-wrap:anywhere] ${ownMessage ? "bg-[#342851] text-ink" : "bg-raised text-ink"}`}>{message.content}</p>
              </div>
            </li>
          )
        })}
        {outbox.map(entry => (
          <li key={entry.clientMessageId} className="ml-auto max-w-[90%] space-y-1 rounded-xl border border-edge bg-[#2a223b] p-2.5">
            <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{entry.content}</p>
            {entry.status === "sending" ? <p role="status" className="text-xs text-muted">Sending…</p> : (
              <div className="space-y-1 text-sm">
                <Notice>Failed to send. {entry.error}</Notice>
                <Button variant="quiet" disabled={!connected} onClick={() => send(entry)}>
                  Retry message
                </Button>
                <Button variant="quiet" onClick={() => discard(entry.clientMessageId)}>Dismiss</Button>
              </div>
            )}
          </li>
        ))}
      </ol>

      {timeline.unread > 0 && (
        <div className="px-4 pb-2"><Button onClick={jumpToLatest}><LuArrowDown aria-hidden="true" />{timeline.unread} unread · Jump to latest</Button></div>
      )}
      {historyError && (
        <div className="space-y-1 px-4 pb-2 text-sm">
          <Notice>{historyError}</Notice>
          <Button variant="quiet" disabled={!connected} onClick={() => {
            setHistoryLoading(true)
            setHistoryRetry(value => value + 1)
          }}>
            Retry chat history
          </Button>
        </div>
      )}

      <form className="space-y-2 border-t border-edge bg-canvas/45 p-3.5 sm:p-4" onSubmit={event => {
        event.preventDefault()
        sendDraft()
      }}>
        <textarea
          aria-label="Chat message"
          className="input min-h-20 resize-y"
          placeholder="Write a message"
          rows={2}
          maxLength={CONTENT_LIMIT}
          value={draft}
          disabled={!connected}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              sendDraft()
            }
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div aria-label="Emoji" className="flex gap-1">
            {EMOJIS.map(emoji => (
              <button
                key={emoji}
                type="button"
                aria-label={"Add " + emoji}
                className="min-h-8 rounded-md px-1.5 motion-safe:transition-colors hover:bg-raised disabled:opacity-50"
                disabled={!connected || draft.length + emoji.length > CONTENT_LIMIT}
                onClick={() => setDraft(previous => previous + emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>
          <Button type="submit" variant="primary" disabled={!connected || !draft.trim() || outbox.length >= OUTBOX_LIMIT}><LuSend aria-hidden="true" /> Send</Button>
        </div>
        {outbox.length >= OUTBOX_LIMIT && <p className="text-sm">Retry or dismiss an unsent message before sending more.</p>}
      </form>
    </section>
  )
}
