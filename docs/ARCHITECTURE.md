# Architecture

Watch Party is a modular monolith. Express exposes guest issuance and health checks. Socket.IO carries room actions and broadcasts. JavaScript room services enforce the same policy in memory and Redis modes. React renders snapshots and controls a YouTube embed in each browser. YouTube serves the media directly.

```mermaid
flowchart TD
    Browser["React Router and room components"] --> Client["Socket client and guest-session recovery"]
    Client --> Edge["Nginx or hosting edge"]
    Edge --> Server["Express and Socket.IO"]
    Server --> Policy["Payload validation and role authorization"]
    Policy --> Room["Room manager"]
    Room --> Domain["Playback transitions, queue, and chat"]
    Domain --> Store["Memory or Redis"]
    Server <-->|"live Socket.IO broadcasts"| Adapter["Optional Redis adapter"]
    Browser --> Player["YouTube API and local playback reconciliation"]
```

## Code map

| Location | Responsibility |
| --- | --- |
| `frontend/src/main.jsx`, `App.jsx` | Mount React in StrictMode, provide router shell, and route Home and WatchRoom. |
| `pages/Home.jsx`, `pages/WatchRoom.jsx` | Create and join forms, room layout, listener lifecycle, recovery, and playback clock probes. The room component keys on the normalized room code. |
| `socket.js`, `roomRequests.js` | Shared Socket.IO client, guest credential cache, acknowledgements, room recovery key, and deferred offline leave. |
| `components/` | Player controls, role-aware participants, invitation copies, queue, and chat. Sidebar panels stay mounted so tab changes preserve drafts and messaging. The player has its own lifecycle. |
| `youtube/` | Validate video references, share one API loader, initialize and destroy players, and reconcile the current snapshot. |
| `backend/server.js`, `app.js` | Process composition and shutdown, guest issuance, liveness, readiness, and aggregate diagnostics. |
| `config.js`, `requestPolicy.js`, `rateLimit.js` | Environment validation, trusted proxy and Origin policy, response headers, and quotas. |
| `socketServer.js`, `socketHandler.js` | Authentication and transport lifecycle, dispatch, storage calls, and post-commit delivery. |
| `requestValidation.js`, `roomPermissions.js`, `appErrors.js` | Payload projection, membership and role checks, structured errors. |
| `roomManager.js`, `playbackService.js`, `roomChat.js`, `videoQueue.js` | Room and participant policies and domain state changes. |
| `guestSessions.js`, `memoryStorage.js`, `redisStorage.js` | Guest credential storage, process-local composition, Redis persistence, leases, and optimistic transactions. |
| `youtubeMetadata.js`, `logger.js` | Bounded public oEmbed lookup and safe structured logging. |
| `compose.yaml`, `frontend/nginx/default.conf`, `.github/workflows/` | Local deployment topology, proxy routes, CI, and the manual release workflow. |

## Room and transport state

A room has a code, name, creation timestamp, host ID, capacity, settings, an ordered participant map, removed-guest expiry map, playback, chat, and queue. Participant identity is a guest UUID. A Socket.IO ID is a transport address that changes on reconnect. A separate membership index maps each guest to one room. Transport subscriptions are maintained after a successful room transition.

Creation generates a six-character code with cryptographic randomness and checks for collisions. Repeated creation of the same room by its host restores membership. Joining an existing room validates the name, capacity, and removed-guest policy, then leaves the previous room if the join succeeds. Explicit departure of the last member closes the room. A room abandoned after disconnect may stay available until its idle deadline.

The register function binds listeners once per socket. Packet and handler queues limit outstanding work and preserve order for one connection. Protected actions check room membership and subscription at dispatch. Redis mode also checks the stored socket lease and session at commit. The frontend registers named listeners before room requests and removes the same listeners when the route changes.

## Reconnection

```mermaid
stateDiagram-v2
    [*] --> Connected: authenticated join
    Connected --> Reserved: transport loss
    Connected --> Released: explicit leave or removal
    Reserved --> Connected: valid guest resumes before grace expires
    Reserved --> Released: grace or credential expires
    Released --> [*]
```

The browser keeps the guest bearer and last successful room reference in tab-scoped storage. Display names are independent of credentials. The newest socket using one guest credential owns the session. The older connection gets a replacement notice. A pending offline leave is sent before route recovery on connect. Successful membership supersedes a pending leave for that room.

Memory mode reserves membership with a local timer. Redis mode holds a 15-second socket lease, renewed every five seconds. When a process crashes, lease expiry makes recovery or cleanup possible on another node. The reconnect grace period is normally 30 seconds. If a host is lost, the earliest available moderator takes priority, then the earliest available participant. Explicit transfer requires an eligible connected guest.

## Redis consistency and delivery

A Lua read retrieves the global revision, targeted room data, membership, and guest presence. The backend applies room logic in JavaScript. A second Lua script compares the revision, lease, and credential before writing. Conflicts retry from fresh state with jitter and a bounded budget. Read-only snapshots also verify the revision. This covers room switches and queue advancement with the associated playback transition. Persisted deadlines are rechecked before sweeping, so a late disconnect cannot remove a newer socket lease.

The Socket.IO Redis adapter handles live delivery. Storage holds authoritative state and recent history. Broadcasts occur after commit, so a crash can interrupt delivery without losing the committed update. Redis-backed browsers request a room snapshot every 15 seconds and after reconnect. Versions and message IDs reconcile duplicates or older packets. Per-room timelines are bounded and forgotten after room cleanup. [Redis key model](REDIS.md#storage-and-transactions) · [Socket.IO delivery guarantees](https://socket.io/docs/v4/delivery-guarantees/) · [Redis Lua](https://redis.io/docs/latest/develop/programmability/eval-intro/)

## Trade-offs

- A single backend codebase and shared rules simplify authorization and parity testing. A single Redis revision simplifies atomic room moves and creates contention across independent rooms.
- Ordered lists and bounded maps suit small room capacities. Queue search, move, and removal scan a list. Redis rewrites changed JSON fields. Larger collections may need a different representation.
- Nginx supports one same-origin local stack. Multiple backends using HTTP polling require transport affinity. Media bandwidth goes directly to YouTube.
- A durable outbox or replay stream could make event delivery more robust. Per-room revisions could reduce contention but need a clear atomic strategy for cross-room moves. Both are proposals. [Deployment guide](DEPLOYMENT.md)
