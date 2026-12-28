import { generatePath } from "react-router"
import { socket } from "./socket"

export const ROOM_ROUTE = "/room/:roomId"
export const USERNAME_MAX_LENGTH = 32
const PLAYBACK_ACTIONS = new Set(["play", "pause", "seek", "change-video", "set-playback-rate", "skip-video", "video-ended"])
const storagePrefix = "watch-party:room:" + (import.meta.env.VITE_SOCKET_URL || window.location.origin)
const recoveryKey = storagePrefix + ":recover"
const pendingLeaveKey = storagePrefix + ":leave"
const memory = new Map()
let leaveInFlight

function readSession(key) {
  try {
    return sessionStorage.getItem(key)
  } catch {
    return memory.get(key)
  }
}

function writeSession(key, roomId) {
  if (roomId) memory.set(key, roomId)
  else memory.delete(key)
  try {
    if (roomId) sessionStorage.setItem(key, roomId)
    else sessionStorage.removeItem(key)
  } catch {
    // The current tab can still recover across transport reconnects in memory.
  }
}

export function hasRoomSession(roomId) {
  return readSession(recoveryKey) === roomId
}

export function rememberRoom(roomId) {
  writeSession(recoveryKey, roomId)
  if (readSession(pendingLeaveKey) === roomId) writeSession(pendingLeaveKey, null)
}

export function forgetRoom(roomId) {
  if (hasRoomSession(roomId)) writeSession(recoveryKey, null)
}

export function getSavedUsername() {
  try {
    return localStorage.getItem("username") ?? ""
  } catch {
    return memory.get("username") ?? ""
  }
}

export function saveUsername(username) {
  memory.set("username", username)
  try {
    localStorage.setItem("username", username)
  } catch {
    // The current tab can use the display name without browser storage.
  }
}

export function normalizeRoomCode(value) {
  if (typeof value !== "string") return null
  const code = value.trim().toUpperCase()
  return /^[A-Z0-9]{6}$/.test(code) ? code : null
}

export function roomPath(roomId) {
  return generatePath(ROOM_ROUTE, { roomId })
}

function safeAcknowledgement(result) {
  if (result?.ok === true) return result
  const error = result?.error
  if (result?.ok === false && typeof error?.code === "string" && /^[A-Z_]{3,50}$/.test(error.code)) {
    if (error.code === "INTERNAL_ERROR") {
      return { ok: false, error: { code: error.code, message: "The server could not complete the request. Try again." } }
    }
    if (typeof error.message === "string" && error.message.length >= 1 && error.message.length <= 240) {
      const { code, message, retryAfterMs } = error
      const retry = Number.isSafeInteger(retryAfterMs) && retryAfterMs > 0 && retryAfterMs <= 60_000 ? { retryAfterMs } : {}
      return { ok: false, error: { code, message, ...retry } }
    }
  }
  return { ok: false, error: { code: "INVALID_RESPONSE", message: "The room server returned an unexpected response. Try again." } }
}

export async function requestRoom(event, payload) {
  try {
    if (PLAYBACK_ACTIONS.has(event)) {
      if (!socket.connected) {
        return { ok: false, error: { code: "NOT_CONNECTED", message: "Reconnect to the room before controlling playback." } }
      }
      return safeAcknowledgement(await socket.volatile.timeout(5000).emitWithAck(event, payload))
    }
    if (!socket.connected && !socket.active) socket.connect()
    return safeAcknowledgement(await socket.timeout(5000).emitWithAck(event, payload))
  } catch {
    return {
      ok: false,
      error: { code: "REQUEST_TIMEOUT", message: "The room server did not respond. Try again." }
    }
  }
}

export async function leaveRoomSession(roomId) {
  if (socket.connected) {
    const result = await requestRoom("leave-room", { roomId })
    if (result.ok) {
      forgetRoom(roomId)
      return result
    }
    if (socket.connected) return result
  }

  forgetRoom(roomId)
  writeSession(pendingLeaveKey, roomId)
  return { ok: true, roomId }
}

function flushPendingLeave() {
  const roomId = readSession(pendingLeaveKey)
  if (!roomId || leaveInFlight === roomId || !socket.connected) return

  leaveInFlight = roomId
  // This packet is sent before route listeners emit a resume on the same connection.
  void requestRoom("leave-room", { roomId }).then(result => {
    if (result.ok && readSession(pendingLeaveKey) === roomId) writeSession(pendingLeaveKey, null)
    if (leaveInFlight === roomId) leaveInFlight = undefined
  })
}

socket.on("connect", flushPendingLeave)
if (socket.connected) flushPendingLeave()
