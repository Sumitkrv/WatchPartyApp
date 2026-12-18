import { createElement, useId, useRef, useState } from "react"
import { LuListVideo, LuMessagesSquare, LuUsersRound } from "react-icons/lu"
import Chat from "./Chat"
import Participants from "./Participants"
import VideoQueue from "./VideoQueue"
import { Card } from "./ui"

const PANELS = [
  { id: "chat", label: "Chat", Icon: LuMessagesSquare },
  { id: "participants", label: "Participants", Icon: LuUsersRound },
  { id: "queue", label: "Queue", Icon: LuListVideo }
]

export default function RoomSidebar({ roomId, userId, users, role, connected, connectionId, chatHistoryLimit, recoveredMessages, queue, playback, onModerate }) {
  const identity = useId()
  const [selected, setSelected] = useState(0)
  const [unread, setUnread] = useState(0)
  const tabs = useRef([])

  function handleKeyboard(event, index) {
    let next = index
    if (event.key === "ArrowLeft") next = (index + PANELS.length - 1) % PANELS.length
    else if (event.key === "ArrowRight") next = (index + 1) % PANELS.length
    else if (event.key === "Home") next = 0
    else if (event.key === "End") next = PANELS.length - 1
    else return
    event.preventDefault()
    setSelected(next)
    tabs.current[next]?.focus()
  }

  const contents = [
    <Chat roomId={roomId} userId={userId} connected={connected} connectionId={connectionId} historyLimit={chatHistoryLimit} recoveredMessages={recoveredMessages} active={selected === 0} onUnreadChange={setUnread} />,
    <Participants users={users} userId={userId} role={role} controlsEnabled={connected} onModerate={onModerate} />,
    queue ? <VideoQueue roomId={roomId} queue={queue} users={users} role={role} connected={connected} {...playback} /> : <p className="p-4 text-sm text-muted" role="status">Loading queue…</p>
  ]

  return (
    <Card as="aside" aria-label="Party activity">
      <div role="tablist" aria-label="Party activity" className="grid grid-cols-[.9fr_1.25fr_.85fr] gap-0.5 rounded-t-2xl border-b border-edge bg-canvas/60 p-1.5">
        {PANELS.map(({ id, label, Icon }, index) => (
          <button
            key={id}
            type="button"
            role="tab"
            ref={node => { tabs.current[index] = node }}
            id={identity + "-" + id}
            aria-controls={identity + "-panel-" + id}
            aria-selected={selected === index}
            aria-label={id === "chat" && unread ? `Chat, ${unread} unread` : label}
            tabIndex={selected === index ? 0 : -1}
            onClick={() => setSelected(index)}
            onKeyDown={event => handleKeyboard(event, index)}
            className="flex min-h-11 min-w-0 flex-wrap items-center justify-center gap-x-1.5 gap-y-0 rounded-lg px-1 py-1 text-xs font-semibold text-muted motion-safe:transition-colors hover:text-ink aria-selected:bg-raised aria-selected:text-accent"
          >
            {createElement(Icon, { "aria-hidden": true, className: "size-[0.85rem] shrink-0" })}
            {label}
            {id === "chat" && unread > 0 && <span aria-hidden="true" className="rounded-full bg-primary px-1.5 text-[0.65rem] text-white">{unread}</span>}
          </button>
        ))}
      </div>
      {PANELS.map(({ id }, index) => (
        <div
          key={id}
          role="tabpanel"
          id={identity + "-panel-" + id}
          aria-labelledby={identity + "-" + id}
          hidden={selected !== index}
          tabIndex={0}
          className="rounded-b-2xl"
        >
          {contents[index]}
        </div>
      ))}
    </Card>
  )
}
