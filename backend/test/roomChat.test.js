const assert = require("node:assert/strict")
const { test } = require("node:test")
const { createRoomChat } = require("../roomChat")

test("chat keeps the newest 100 messages and deduplicates retries after history eviction", () => {
  const chat = createRoomChat()
  const actor = { id: "guest-1", name: "Viewer", role: "participant" }
  const guest = {}
  const request = { clientMessageId: "first", content: "Hello" }
  const first = chat.send(actor, guest, request, 100)
  assert.equal(first.ok, true)

  for (let index = 1; index <= 105; index++) chat.system("Notice " + index)

  const history = chat.history()
  assert.equal(history.length, 100)
  assert.equal(history[0].sequence, 7)
  assert.equal(history.at(-1).content, "Notice 105")
  history.pop()
  assert.equal(chat.history().length, 100)
  assert.deepEqual(chat.send(actor, guest, request, 10_000), {
    ok: true, duplicate: true, messageId: first.messageId, message: null
  })
  assert.equal(chat.history().at(-1).sequence, 106)
  assert.equal(chat.send(actor, guest, request, 300_100).duplicate, false)
})

test("chat limits accepted messages per guest across rooms and recovers after the rolling window", () => {
  const first = createRoomChat()
  const second = createRoomChat()
  const actor = { id: "guest-1", name: "Viewer", role: "participant" }
  const guest = {}
  const send = (chat, id, now) => chat.send(actor, guest, { clientMessageId: id, content: "Hi" }, now)

  for (let index = 0; index < 5; index++) {
    assert.equal(send(first, String(index), 100 + index * 100).ok, true)
  }
  assert.equal(send(second, "excess", 10_099).error.code, "CHAT_RATE_LIMITED")
  assert.equal(send(first, "0", 10_099).duplicate, true)
  assert.equal(send(second, "excess", 10_100).ok, true)
  assert.equal(send(second, "next", 10_100).error.code, "CHAT_RATE_LIMITED")
})
