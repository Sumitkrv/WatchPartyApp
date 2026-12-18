import { useState } from "react"
import { LuCopy, LuLink } from "react-icons/lu"
import { Button, Input } from "./ui"

export default function RoomShare({ roomId }) {
  const [feedback, setFeedback] = useState(null)
  const inviteLink = new URL("/room/" + roomId, window.location.origin).href

  async function copy(value, label) {
    try {
      await navigator.clipboard.writeText(value)
      setFeedback({ text: label + " copied." })
    } catch {
      setFeedback({ text: "Select and copy the " + label.toLowerCase() + " below.", value })
    }
  }

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => copy(inviteLink, "Invitation link")}><LuLink aria-hidden="true" /> Copy Invitation Link</Button>
        <Button onClick={() => copy(roomId, "Room code")}><LuCopy aria-hidden="true" /> Copy Room Code</Button>
      </div>
      {feedback && <p role="status" className="text-xs text-muted">{feedback.text}</p>}
      {feedback?.value && (
        <Input aria-label="Text to copy" readOnly value={feedback.value} onFocus={event => event.target.select()} />
      )}
    </div>
  )
}
