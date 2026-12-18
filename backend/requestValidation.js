const { appError } = require("./appErrors")

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const CHAT_REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/
const ROOM_CODE = /^[a-z0-9]{6}$/i
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"])
const UNSAFE_NAME = /[\p{Cc}\p{Cf}]/u
const PLAYBACK_RATES = new Set([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2])
const MAX_PLAYBACK_SECONDS = 24 * 60 * 60

function isYouTubeVideoId(value) {
  return typeof value === "string" && value.length === 11 && VIDEO_ID.test(value)
}

function isGuestToken(value) {
  return typeof value === "string" && value.length === 43 && TOKEN.test(value)
}

function isChatRequestId(value) {
  return typeof value === "string" && CHAT_REQUEST_ID.test(value)
}

function normalizeChatContent(value) {
  const content = typeof value === "string" ? value.trim() : ""
  return content.length >= 1 && content.length <= 500 ? content : undefined
}

function isPlaybackPosition(value) {
  return Number.isFinite(value) && value >= 0 && value <= MAX_PLAYBACK_SECONDS
}

function isPlaybackDuration(value) {
  return isPlaybackPosition(value) && value > 0
}

function isPlaybackRate(value) {
  return PLAYBACK_RATES.has(value)
}

function normalizeUsername(value) {
  if (typeof value !== "string" || UNSAFE_NAME.test(value)) return
  const name = value.normalize("NFKC").trim().replace(/\s+/g, " ")
  if (name.length >= 1 && name.length <= 32) return name
}

function normalizeRoomName(value) {
  if (typeof value !== "string" || UNSAFE_NAME.test(value)) return
  const name = value.trim()
  if (name.length <= 60) return name
}

function normalizeRoomCode(value) {
  if (typeof value !== "string") return
  const code = value.trim()
  if (ROOM_CODE.test(code)) return code.toUpperCase()
}

function validated(predicate) {
  return value => predicate(value) ? value : undefined
}

function field(parse, code, message, optional = false) {
  return { parse, code, message, optional }
}

const roomId = field(normalizeRoomCode, "INVALID_ROOM_CODE", "Enter a six-character room code using letters and numbers.")
const username = field(normalizeUsername, "INVALID_USERNAME", "Enter a username between 1 and 32 characters without hidden control characters.")
const roomName = field(normalizeRoomName, "INVALID_ROOM_NAME", "Enter a room name with up to 60 characters and no hidden control characters.", true)
const videoId = field(validated(isYouTubeVideoId), "INVALID_VIDEO", "Enter a valid 11-character YouTube video ID.")
const seconds = field(validated(isPlaybackPosition), "INVALID_POSITION", "Enter a playback time between 0 and 86,400 seconds.")
const duration = field(validated(isPlaybackDuration), "INVALID_DURATION", "Enter a positive video duration of at most 86,400 seconds.")
const playbackRate = field(validated(isPlaybackRate), "INVALID_PLAYBACK_RATE", "Choose a supported room playback rate.")
const version = field(validated(value => Number.isSafeInteger(value) && value >= 0), "INVALID_VERSION", "Use a valid nonnegative state version.")
const toIndex = field(validated(value => Number.isInteger(value) && value >= 0 && value < 100), "INVALID_QUEUE_POSITION", "Choose a position within the queue.")
const uuid = validated(value => typeof value === "string" && value.length === 36 && UUID.test(value))
const targetId = field(uuid, "INVALID_MEMBER_ID", "Choose a valid room participant.")
const itemId = field(uuid, "INVALID_QUEUE_ITEM", "Choose a valid queue item.")
const enabled = field(validated(value => typeof value === "boolean"), "INVALID_ROLE", "Specify whether the guest should be a moderator.")
const content = field(normalizeChatContent, "INVALID_CHAT_MESSAGE", "Enter a message between 1 and 500 characters.")
const clientMessageId = field(validated(isChatRequestId), "INVALID_CHAT_ID", "The message needs a valid request ID.")
const token = field(validated(isGuestToken), "INVALID_GUEST_SESSION", "A valid guest session is required.")

const SOCKET_SCHEMAS = new Map(Object.entries({
  "create-room": { username, roomName },
  "join-room": { roomId, username },
  "resume-room": { roomId },
  "leave-room": { roomId },
  "close-room": { roomId },
  "set-moderator": { roomId, targetId, enabled },
  "remove-member": { roomId, targetId },
  "transfer-host": { roomId, targetId },
  play: { roomId },
  pause: { roomId },
  seek: { roomId, seconds },
  "change-video": { roomId, videoId },
  "set-playback-rate": { roomId, playbackRate },
  "get-playback-state": { roomId },
  "get-room-state": { roomId },
  "playback-clock": {},
  "video-ended": { roomId, videoId, version, duration },
  "skip-video": { roomId, videoId, version, queueVersion: version },
  "get-chat-history": { roomId },
  "send-chat-message": { roomId, clientMessageId, content },
  "add-queue-video": { roomId, videoId },
  "remove-queue-video": { roomId, itemId },
  "move-queue-video": { roomId, itemId, toIndex, queueVersion: version },
  "get-queue-video-title": { roomId, itemId },
  "revoke-guest-session": {}
}))

function projectFields(schema, payload) {
  if (!payload || typeof payload !== "object") {
    return appError("INVALID_PAYLOAD", "Send a valid request object.")
  }
  const prototype = Object.getPrototypeOf(payload)
  if ((prototype !== Object.prototype && prototype !== null) || Object.keys(payload).some(key => UNSAFE_KEYS.has(key))) {
    return appError("INVALID_PAYLOAD", "Send a valid request object.")
  }

  const safe = {}
  for (const [key, rule] of Object.entries(schema)) {
    const isPresent = Object.hasOwn(payload, key)
    if (!isPresent && rule.optional) continue
    const value = rule.parse(isPresent ? payload[key] : undefined)
    if (value === undefined) return appError(rule.code, rule.message)
    safe[key] = value
  }
  return { ok: true, payload: safe }
}

function validateSocketPayload(event, payload) {
  const schema = SOCKET_SCHEMAS.get(event)
  if (!schema) return appError("UNKNOWN_EVENT", "This room request is not supported.")
  return projectFields(schema, payload)
}

function readGuestToken(auth) {
  const result = projectFields({ token }, auth)
  return result.ok ? result.payload.token : null
}

module.exports = {
  validateSocketPayload, readGuestToken, isGuestToken, isYouTubeVideoId, isChatRequestId, normalizeChatContent,
  isPlaybackPosition, isPlaybackDuration, isPlaybackRate, MAX_PLAYBACK_SECONDS,
  isSocketEvent: event => SOCKET_SCHEMAS.has(event)
}
