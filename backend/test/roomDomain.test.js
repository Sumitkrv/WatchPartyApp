const assert = require("node:assert/strict")
const { test } = require("node:test")
const { createGuestSessions } = require("../guestSessions")
const { createRoomManager, generateRoomCode } = require("../roomManager")
const { authorizeRoomAction } = require("../roomPermissions")
const { createVideoQueue } = require("../videoQueue")

test("generates six-character room codes from the unambiguous alphabet", () => {
  for (let index = 0; index < 64; index++) {
    assert.match(generateRoomCode(), /^[A-HJ-NP-Z2-9]{6}$/)
  }
})

test("checks for a room code collision before inserting room state", () => {
  let occupied
  class CollisionOnFirstLookup extends Map {
    has(code) {
      occupied ??= code
      return code === occupied || super.has(code)
    }
  }
  const records = new CollisionOnFirstLookup()
  const rooms = createRoomManager({ rooms: records, clock: () => 2000 })
  const { room } = rooms.createRoom("host", "Host", "Movie night", 10_000)
  assert.notEqual(room.id, occupied)
  assert.equal(records.size, 1)
  assert.equal(rooms.roomIdForGuest("host"), room.id)
})

test("keeps membership stable across retries and moves and prefers an available moderator as successor", () => {
  const rooms = createRoomManager({ clock: () => 1000 })
  const first = rooms.createRoom("host", "Host", "First", 10_000).room.id
  const second = rooms.createRoom("other", "Other", "Second", 10_000).room.id
  rooms.joinRoom(first, "viewer", "Viewer", 10_000)
  rooms.joinRoom(first, "moderator", "Moderator", 10_000)
  rooms.setModerator(first, "moderator", true)
  assert.equal(rooms.joinRoom(first, "moderator", "Changed", 10_000).changed, false)
  assert.equal(rooms.getMember(first, "moderator").name, "Moderator")
  assert.equal(rooms.joinRoom(first, "impostor", "vIEWER", 10_000).error.code, "USERNAME_IN_USE")

  const moved = rooms.joinRoom(second, "host", "Host", 10_000)
  assert.equal(moved.previous.remainingRoom.hostId, "moderator")
  assert.equal(rooms.getMember(first, "host"), null)
  assert.equal(rooms.getMember(second, "host").role, "participant")
  assert.equal(rooms.roomIdForGuest("host"), second)
})

test("guest credentials expire at the deadline, reject forgery, and can be revoked", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 })
  const sessions = createGuestSessions(100, 1)
  const issued = sessions.issue()
  const authenticated = sessions.authenticate(issued.token)
  assert.equal(authenticated.userId, issued.userId)
  assert.equal(Object.hasOwn(authenticated, "token"), false)
  assert.equal(sessions.authenticate("A".repeat(42)), null)
  const replacement = issued.token.at(0) === "A" ? "B" : "A"
  assert.equal(sessions.authenticate(replacement + issued.token.slice(1)), null)
  assert.equal(sessions.isActive({ ...authenticated }), false)
  assert.equal(sessions.issue(), null)
  t.mock.timers.tick(100)
  assert.equal(sessions.isActive(authenticated), false)
  const next = sessions.issue()
  assert.ok(next, "expired records must free capacity before issuing a session")
  assert.equal(sessions.authenticate(issued.token), null)
  assert.notEqual(next.userId, issued.userId)
  sessions.revoke(sessions.authenticate(next.token))
  assert.equal(sessions.authenticate(next.token), null)
})

test("authorizes the room role and moderation target independently of client claims", () => {
  const rooms = createRoomManager({ clock: () => 1000 })
  const { room } = rooms.createRoom("host", "Host", "Room", 10_000)
  for (const id of ["mod", "peer", "viewer"]) rooms.joinRoom(room.id, id, id, 10_000)
  for (const id of ["mod", "peer"]) rooms.setModerator(room.id, id, true)
  const cases = [
    ["host", "change-video"], ["mod", "seek"], ["viewer", "add-queue-video"],
    ["mod", "remove-member", "viewer"], ["mod", "remove-member", "host", "FORBIDDEN"],
    ["mod", "remove-member", "peer", "FORBIDDEN"], ["mod", "set-moderator", "viewer", "FORBIDDEN"],
    ["mod", "change-video", undefined, "FORBIDDEN"], ["viewer", "play", undefined, "FORBIDDEN"],
    ["outsider", "get-room-state", undefined, "NOT_IN_ROOM"]
  ]
  for (const [userId, action, targetId, code] of cases) {
    const result = authorizeRoomAction(rooms, { roomId: room.id, userId, subscribed: true, action, targetId, role: "host" })
    assert.equal(result.error?.code, code, `${userId} ${action} ${targetId ?? ""}`)
  }
  assert.equal(authorizeRoomAction(rooms, {
    roomId: room.id, userId: "host", subscribed: false, action: "close-room"
  }).error.code, "NOT_IN_ROOM")
  rooms.markReconnecting("mod")
  assert.equal(authorizeRoomAction(rooms, {
    roomId: room.id, userId: "host", subscribed: true, action: "transfer-host", targetId: "mod"
  }).error.code, "MEMBER_RECONNECTING")
})

test("versioned queue changes preserve order and leave invalid or no-op requests unchanged", () => {
  const queue = createVideoQueue(2, undefined, () => 2000)
  const first = queue.add("M7lc1UVf-VE", "host").queue.items[0]
  const second = queue.add("aqz-KE-bpKQ", "viewer").queue.items[1]
  assert.equal(first.createdAt, 2000)
  assert.equal(second.addedBy, "viewer")
  assert.notEqual(first.id, second.id)
  assert.equal(queue.add(first.videoId, "viewer").error.code, "DUPLICATE_VIDEO")
  assert.equal(queue.add("dQw4w9WgXcQ", "viewer").error.code, "QUEUE_FULL")
  assert.equal(queue.move(first.id, 1, 1).error.code, "STALE_QUEUE")
  assert.equal(queue.move(first.id, 0, 2).changed, false)
  assert.deepEqual(queue.move(second.id, 0, 2).queue.items.map(item => item.id), [second.id, first.id])
  assert.equal(queue.remove(second.id).queue.version, 4)
  assert.equal(queue.first().id, first.id)
  assert.equal(queue.remove(second.id).error.code, "QUEUE_ITEM_NOT_FOUND")
  assert.equal(queue.version, 4)
})
