# Socket and HTTP contracts

Socket.IO carries room commands after authentication with `auth: { token }`. Every client event takes one payload object, including `{}` for events with no fields. Use acknowledgement callbacks. Creation, join, resume, and leave require them to act. Results use `{ ok: true, ... }` or `{ ok: false, error: { code, message, retryAfterMs? } }`.

## HTTP

| Request | Behavior |
| --- | --- |
| `POST /guest-session` | Empty body. Returns HTTP 201 with `token`, stable `userId`, and `expiresAt` in epoch milliseconds. |
| `GET /health` | Process liveness on the backend. Nginx serves its own liveness at this path in Compose. |
| `GET /ready` | Returns 200 when the backend can serve traffic and 503 during drain or required Redis unavailability. |

## Client requests

`roomId` is a six-character room code. Video IDs use the 11-character YouTube format. Participant and queue item IDs are UUIDs. Versions are nonnegative safe integers. The backend derives identity and role from server state.

| Event | Payload fields | Permission and result |
| --- | --- | --- |
| `create-room` | `username, roomName?` | Authenticated guest. Creates or restores a room. Returns `room, userId`. |
| `join-room` | `roomId, username` | Authenticated guest. Checks room existence, capacity, name, and removal status. Returns `room, userId`. |
| `resume-room` | `roomId` | Authenticated guest with an existing reservation. Returns `room, userId`. |
| `leave-room` | `roomId` | A guest can release their own membership, including before transport subscription. Missing membership succeeds idempotently. Returns `roomId`. |
| `play`, `pause` | `roomId` | Host or moderator. Returns playback `state` and `roomId`. |
| `seek` | `roomId, seconds` | Host or moderator. Seconds range from 0 to 86,400. Returns playback state. |
| `change-video` | `roomId, videoId` | Host. Starts at zero and resets speed. Returns playback state and queue if it changed. |
| `set-playback-rate` | `roomId, playbackRate` | Host. Rates are 0.25 to 2 in 0.25 increments. Returns playback state. |
| `get-playback-state` | `roomId` | Member. Returns `roomId, state`. |
| `get-room-state` | `roomId` | Member. Returns `room, messages`. |
| `playback-clock` | `{}` | Authenticated guest. Returns `serverTime` in epoch milliseconds. |
| `video-ended` | `roomId, videoId, version, duration` | Host or moderator. Checks the current playback and reported end. Returns playback state and any changed queue. |
| `skip-video` | `roomId, videoId, version, queueVersion` | Host. Advances the queue after checking both revisions. |
| `get-chat-history` | `roomId` | Member. Returns `roomId, messages` in sequence order. |
| `send-chat-message` | `roomId, clientMessageId, content` | Member. Returns `roomId, messageId, message, duplicate`. A duplicate receipt can return a null message once history evicts it. |
| `add-queue-video` | `roomId, videoId` | Member. Returns `roomId, queue`. |
| `remove-queue-video` | `roomId, itemId` | Host. Returns `roomId, queue`. |
| `move-queue-video` | `roomId, itemId, toIndex, queueVersion` | Host. Checks revision and index. Returns `roomId, queue`. |
| `get-queue-video-title` | `roomId, itemId` | Member. Returns `roomId, itemId, title`, where title may be null. Revalidates after the external lookup. |
| `set-moderator` | `roomId, targetId, enabled` | Host. Changes another eligible member's role. |
| `remove-member` | `roomId, targetId` | Host can remove moderators or participants. Moderator can remove participants. The target's guest credential remains blocked from the room until expiry. |
| `transfer-host` | `roomId, targetId` | Host. The target must be a connected member. The former host becomes a participant. |
| `close-room` | `roomId` | Host. Deletes the room and sends a terminal notice to connected members. |
| `revoke-guest-session` | `{}` | Authenticated guest. Revokes their own credential and disconnects the socket. |

Moderation and close commands acknowledge with `roomId`. Successful playback and queue commands may carry additional fields. Guest identity and role fields from clients are ignored by schema projection. [Security and implementation boundaries](SECURITY.md)

## Server broadcasts

| Event | Positional arguments |
| --- | --- |
| `participants` | `users, roomId, rosterVersion?`. Redis mode includes a revision. Each roster entry has `id, name, role, connectionStatus`. |
| `playback-state` | `state, roomId, queue?`. Queue advancement can include the changed queue in the same event. |
| `queue-state` | `queue, roomId`. Queue snapshot has `items, capacity, version`. |
| `chat-message` | `message, roomId`. Message fields include `id, sequence, timestamp, type, senderId, username, role, content` and `clientMessageId` for user messages. |
| `room-ended` | `{ roomId, reason, message }` for closure or removal. |
| `guest-session-ended` | `{ reason, message }` for replacement, expiry, or revocation. |

A room snapshot includes `id, name, hostId, participants, createdAt, maxCapacity, chatHistoryLimit, settings, playback, queue`, plus `rosterVersion` in Redis. Chat recovery uses a separate history fetch or the combined `get-room-state` response.

Common failures include `INVALID_PAYLOAD`, `INVALID_GUEST_SESSION`, `ROOM_NOT_FOUND`, `ROOM_FULL`, `ROOM_BANNED`, `ROOM_EXPIRED`, `NOT_IN_ROOM`, `FORBIDDEN`, `STALE_PLAYBACK`, `STALE_QUEUE`, `NOT_AT_VIDEO_END`, `RATE_LIMITED`, `CHAT_RATE_LIMITED`, `STORAGE_BUSY`, `STORAGE_UNAVAILABLE`, and `SERVER_DRAINING`. A lost Redis lease can produce `LEASE_LOST`, which closes the transport for recovery. `SESSION_REPLACED` terminates the older socket. A timeout can occur after a server commit. Use the room snapshot to reconcile results before retrying non-idempotent operations.
