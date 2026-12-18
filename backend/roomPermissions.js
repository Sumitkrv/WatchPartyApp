const { appError: roomError } = require("./appErrors")

const ROOM_ROLES = new Map(Object.entries({
  host: new Set(["play", "pause", "seek", "change-video", "set-playback-rate", "get-playback-state", "set-moderator", "remove-member", "transfer-host", "close-room", "leave-room",
    "remove-queue-video", "move-queue-video", "skip-video", "video-ended"]),
  moderator: new Set(["play", "pause", "seek", "get-playback-state", "remove-member", "leave-room", "video-ended"]),
  participant: new Set(["get-playback-state", "leave-room"])
}))

const TARGET_ACTIONS = new Set(["set-moderator", "remove-member", "transfer-host"])
const MEMBER_ACTIONS = new Set(["get-room-state", "get-chat-history", "send-chat-message", "add-queue-video", "get-queue-video-title"])

function authorizeRoomAction(rooms, { roomId, userId, subscribed, action, targetId }) {
  const actor = rooms.getMember(roomId, userId)
  if (!actor || !subscribed) return roomError("NOT_IN_ROOM", "You are not a member of this room.")
  if (!MEMBER_ACTIONS.has(action) && !ROOM_ROLES.get(actor.role)?.has(action)) {
    return roomError("FORBIDDEN", "Your role cannot perform this action.")
  }

  if (TARGET_ACTIONS.has(action)) {
    const target = rooms.getMember(roomId, targetId)
    if (!target) return roomError("MEMBER_NOT_FOUND", "That guest is not in this room.")
    if (target.id === actor.id || target.role === "host" ||
      (action === "remove-member" && actor.role === "moderator" && target.role !== "participant")) {
      return roomError("FORBIDDEN", "Your role cannot perform this action on that guest.")
    }
    if (action === "transfer-host" && target.connectionStatus !== "connected") {
      return roomError("MEMBER_RECONNECTING", "Choose a connected guest to host the room.")
    }
  }

  return { ok: true, actor }
}

module.exports = { authorizeRoomAction }
