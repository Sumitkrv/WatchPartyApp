const { randomUUID } = require("node:crypto")
const { appError: roomError } = require("./appErrors")
const { DEFAULT_LIMITS, DEFAULT_RATES } = require("./config")
const { isChatRequestId, normalizeChatContent } = require("./requestValidation")

const RATE_WINDOW_MS = 10_000
const RECEIPT_LIMIT = 1_000
const RECEIPT_TTL_MS = 5 * 60_000

function createRoomChat({ historyLimit = DEFAULT_LIMITS.messageHistory, rateLimit = DEFAULT_RATES.chat, stored, clock = Date.now } = {}) {
  const messages = stored?.messages ?? []
  const receipts = new Map(stored?.receipts)
  let sequence = stored?.sequence ?? 0

  function append(fields, timestamp) {
    const message = { id: randomUUID(), sequence: ++sequence, timestamp, ...fields }
    messages.push(message)
    if (messages.length > historyLimit) messages.shift()
    return message
  }

  function pruneReceipts(now) {
    for (const [key, receipt] of receipts) {
      if (receipt.expiresAt > now) break
      receipts.delete(key)
    }
  }

  function send(actor, guest, payload, now = clock()) {
    const clientMessageId = payload?.clientMessageId
    if (!isChatRequestId(clientMessageId)) {
      return roomError("INVALID_CHAT_ID", "The message needs a valid request ID.")
    }

    pruneReceipts(now)
    const key = actor.id + ":" + clientMessageId
    const receipt = receipts.get(key)
    if (receipt) {
      const message = messages.find(entry => entry.id === receipt.messageId) ?? null
      return { ok: true, duplicate: true, messageId: receipt.messageId, message }
    }

    const content = normalizeChatContent(payload.content)
    if (!content) {
      return roomError("INVALID_CHAT_MESSAGE", "Enter a message between 1 and 500 characters.")
    }

    const recent = (guest.chatSentAt ?? []).filter(timestamp => now - timestamp < RATE_WINDOW_MS)
    if (recent.length >= rateLimit) {
      return roomError("CHAT_RATE_LIMITED", "You are sending messages too quickly. Wait a few seconds and retry.", {
        retryAfterMs: RATE_WINDOW_MS - (now - recent[0])
      })
    }

    const message = append({
      type: "message",
      senderId: actor.id,
      username: actor.name,
      role: actor.role,
      content,
      clientMessageId
    }, now)
    guest.chatSentAt = [...recent, now]

    receipts.set(key, { messageId: message.id, expiresAt: now + RECEIPT_TTL_MS })
    if (receipts.size > RECEIPT_LIMIT) receipts.delete(receipts.keys().next().value)
    return { ok: true, duplicate: false, messageId: message.id, message }
  }

  function system(content) {
    return append({ type: "system", senderId: null, username: "System", role: "system", content }, clock())
  }

  return { history: () => messages.slice(), send, system, record: () => ({ messages, receipts: [...receipts], sequence }) }
}

module.exports = { createRoomChat }
