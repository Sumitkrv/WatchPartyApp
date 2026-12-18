# Redis deployment

Watch Party supports `STORAGE_MODE=memory` for a single backend and `STORAGE_MODE=redis` for several backend instances sharing one Redis primary. All instances in an installation use the same `REDIS_URL`, `REDIS_PREFIX`, room limits, and timeout settings. Use different prefixes for separate installations. Keep Redis on a private network and configure authentication and TLS for hosted deployments.

## Local setup

From the project root, start Redis with `docker compose up -d redis`. Compose binds Redis to loopback and stores data in a named volume. Change the host port by setting `REDIS_PORT` before starting Compose.

Copy the backend and frontend `.env.example` files to `.env` when those files are missing. Set these values in `backend/.env`.

```dotenv
STORAGE_MODE=redis
REDIS_URL=redis://127.0.0.1:6379
REDIS_PREFIX=watch-party
```

Run `npm ci` and `npm run dev` in both directories, using separate terminals. To start another backend on Windows, open a PowerShell terminal in `backend` and run the following.

```powershell
$env:PORT = "3001"
npm.cmd start
```

The backend ignores `.env` values when the same variable is already set in the shell, so both processes share a Redis endpoint and listen on separate ports. The frontend uses the backend URL from `frontend/.env`. To exercise two direct browser connections, start a second Vite instance with `VITE_SOCKET_URL=http://localhost:3001` and `npm run dev -- --port 5174`. Include both Vite origins in `ALLOWED_FRONTEND_ORIGINS` on both backends. Copy the room code and use the second frontend's Join Room form.

`GET /health` checks that the process is alive. `GET /ready` pings the Redis command, publisher, and subscriber connections in Redis mode. Use it for load balancer readiness. Failed startup exits with a controlled error. Requests that need unavailable Redis return an error or reject the connection. The backend does not create independent memory state when Redis is unavailable.

## Storage and transactions

The room manager applies the same validation, role, queue, chat, and playback rules in both modes. In Redis mode a Lua read retrieves a revision, room records, and their guest presence together. The backend applies the rules in JavaScript and uses another Lua script to verify the revision, active socket lease, and unexpired guest credential before writing. It also verifies the revision for read-only snapshots. A conflicting revision causes a retry from fresh state, with randomized backoff and a bounded retry window. Requests that exhaust those retries return `STORAGE_BUSY`. Socket effects run after the commit succeeds. Room moves, role changes, and queue advancement commit as a single operation. Redis server time anchors playback and deadlines across backend instances, and the room's playback version increments with each accepted mutation.

Application keys start with `<REDIS_PREFIX>:v1:`.

| Suffix | Redis type and contents |
| --- | --- |
| `room:<code>` | Hash with separate fields for metadata, ordered participants, removed guests, playback, queue, and chat. Structured fields use JSON so the domain layer restores participant order, queue versions, chat sequences, and duplicate-send receipts. |
| `rooms`, `membership` | Set of room codes and hash from guest ID to current room code. |
| `revision` | Monotonically increasing string counter used for transaction validation and roster ordering. |
| `session:<sha256>`, `sessions` | Expiring guest record keyed by token digest and sorted set of session deadlines for the shared capacity limit. |
| `presence`, `lease:<guest>`, `due:guests` | Hash of lease and grace records, expiring key for the owning socket ID, and sorted set of cleanup deadlines. |
| `due:rooms` | Sorted set of empty-room inactivity deadlines. |
| `rate:<group>:<sha256>`, `rate-index:<group>`, `chat-rate:<guest>` | Expiring shared rate counters, per-group index, and the rolling window for accepted chat sends. |

A connected socket renews its 15-second lease every five seconds. Redis holds the deadline and socket ID, so another process can handle a crashed server's guests. Once the lease expires, the configured reconnect grace period runs before removal. Any backend can sweep due records. The transaction rechecks the deadline and current ownership so competing sweepers or a late disconnect cannot evict a newer connection. The room manager transfers host rights to an available moderator or participant. An empty abandoned room has a logical TTL in the room deadline set. A rejoin cancels it in the same transaction. Active rooms have no Redis key TTL. Session, lease, and rate keys have physical TTLs.

## Broadcasts and recovery

The Socket.IO Redis adapter uses separate publisher and subscriber connections and channels under `<REDIS_PREFIX>:v1:socket.io`. These channels carry live notifications between instances. Authoritative state and recent chat history live in the application keys. The adapter can miss notifications during a Redis or backend interruption. Redis-backed clients request an authenticated `get-room-state` snapshot every 15 seconds for participants, chat, playback, and the queue. They also use the existing resume request after reconnecting. Playback, roster and queue versions and chat message IDs reconcile delayed notifications with fresh snapshots. History recovery is limited to the configured retained window. [Socket.IO Redis adapter](https://socket.io/docs/v4/redis-adapter/) · [Redis Pub/Sub delivery semantics](https://redis.io/docs/latest/develop/pubsub/)

## Persistence and scaling limits

Compose uses AOF with `appendfsync everysec` and a named volume. Backend restarts keep state while Redis remains available. A Redis or host crash can lose roughly the last second of writes under the configured fsync policy. The local Compose service uses a single Redis primary and a loopback port. Production durability and availability depend on your Redis replication, filesystem, backup, and failover settings. Keep the Redis eviction policy at `noeviction` and watch memory consumption. [Redis persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)

With Socket.IO HTTP long polling enabled, the load balancer must keep requests for the same Engine.IO session on one backend. Forward WebSocket upgrades too. A WebSocket-only client configuration can use one upgraded connection per session without polling affinity. [Socket.IO multiple-node deployment](https://socket.io/docs/v4/using-multiple-nodes/)

This implementation targets a single Redis primary endpoint. Redis Cluster sharding requires a different transaction and key-placement scheme. A global revision serializes commits across rooms, which can produce retries even for independent rooms. Bounded room state is loaded for each mutation, with JSON arrays rewritten when the relevant field changes. Those trade-offs and the periodic snapshot requests should be measured against the intended workload before setting capacity.

Run `npm test` in `backend` for the default suite. Set `REDIS_TEST_URL=redis://127.0.0.1:6379` in the backend test terminal to include the two-instance, restart, deadline, and outage integration tests. Tests use private key prefixes and remove their own records.
