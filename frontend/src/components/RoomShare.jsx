import { useState } from "react"
import { LuCopy, LuLink } from "react-icons/lu"
import { roomPath } from "../roomRequests"
import { Button, Input } from "./ui"

function copyWithSelection(value) {
  if (typeof document.execCommand !== "function") return false

  const previousFocus = document.activeElement
  const field = document.createElement("textarea")
  field.value = value
  field.readOnly = true
  field.tabIndex = -1
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0"
  document.body.append(field)
  try {
    field.focus({ preventScroll: true })
    field.select()
    return document.execCommand("copy")
  } catch {
    return false
  } finally {
    field.remove()
    previousFocus?.focus({ preventScroll: true })
  }
}

export default function RoomShare({ roomId }) {
  const [feedback, setFeedback] = useState(null)
  const inviteLink = new URL(roomPath(roomId), window.location.origin).href

  async function copy(value, label, success) {
    setFeedback(null)
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      if (!copyWithSelection(value)) {
        setFeedback({ text: "Couldn't copy the " + label + ". Select and copy it below.", value })
        return
      }
    }
    setFeedback({ text: success })
  }

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => copy(inviteLink, "invite link", "Invite link copied!")}><LuLink aria-hidden="true" /> Copy Invitation Link</Button>
        <Button onClick={() => copy(roomId, "room code", "Room code copied.")}><LuCopy aria-hidden="true" /> Copy Room Code</Button>
      </div>
      {feedback && <p role="status" className="text-xs text-muted">{feedback.text}</p>}
      {feedback?.value && (
        <Input aria-label="Text to copy" readOnly value={feedback.value} onFocus={event => event.target.select()} />
      )}
    </div>
  )
}
