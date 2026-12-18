# YouTube Watch Party

Watch Party is a real-time web app for groups watching the same YouTube video. Guests join with a room code or an invitation link. The room shares a playback timeline, participant roles, chat, and a queue.

## Problem

Sending a video link leaves each viewer with an independent player. People start at different times, miss seeks and pauses, and lose their place on refresh. Watch Party keeps one authoritative timeline per room, then reconciles each viewer's embedded player with that timeline as network and player conditions change.

## Features and status

| Status | Scope |
| --- | --- |
| Implemented and exercised | Room creation, invitation URLs, guest sessions, host and moderator controls, host transfer, server-authoritative playback, manual sync, bounded chat, and a shared video queue. |
| Implemented and exercised | Reconnect and refresh recovery, Redis-backed shared state, cross-instance broadcasts, Docker Compose, local load tests, and a Redis-backed CI configuration. |
| Implemented with limits | Automatic queue progression depends on an authorized player reporting the end. Chat replay is bounded. The embed is subject to YouTube availability, browser autoplay, and buffering. |
| Prepared | A manual, CI-gated release workflow and production deployment instructions. Hosted deployment and production TLS verification are pending. |

## Screenshots

![Watch Party landing page](docs/screenshots/landing-desktop.png)

![Watch Party room on desktop](docs/screenshots/room-desktop.png)

[Tablet room](docs/screenshots/room-tablet.png) · [Mobile room](docs/screenshots/room-mobile.png)

These are existing project screenshots. The browser tests substitute a deterministic player for the actual YouTube embed.

## Stack and layout

- **Frontend** React, React Router, Vite, JavaScript, Tailwind CSS, React Icons, Socket.IO Client, and the YouTube IFrame Player API.
- **Backend** Node.js 24 LTS, Express, Socket.IO, ioredis, and the Socket.IO Redis adapter.
- **Verification and delivery** Node's test runner, Vitest, React Testing Library, Playwright, Docker, Nginx, Redis, and GitHub Actions.

| Path | Purpose |
| --- | --- |
| `frontend/src/pages/` | Home, invitation entry, and room lifecycle |
| `frontend/src/components/` | Player, participant roster, room actions, chat, queue, and shared controls |
| `frontend/src/youtube/` | URL parsing, API startup, player lifecycle, and timeline reconciliation |
| `backend/server.js`, `app.js` | Process startup, shutdown, guest-session HTTP endpoint, health and readiness |
| `backend/socketServer.js`, `socketHandler.js`, `roomPermissions.js` | Transport and authentication, event dispatch, and room authorization |
| `backend/roomManager.js`, `playbackService.js`, `roomChat.js`, `videoQueue.js` | Room domain rules |
| `backend/memoryStorage.js`, `redisStorage.js` | Local storage and distributed storage |
| `backend/test/`, `frontend/test/`, `frontend/e2e/` | Unit, real Socket.IO integration, and browser tests |
| `backend/performance/`, `backend/scripts/` | Local workload and Compose smoke check |
| `compose.yaml`, `frontend/nginx/`, `.github/workflows/` | Container topology, reverse proxy, CI, and optional release |

## Run locally

Use Node.js 24 LTS. In two separate terminals, run these commands from the repository root. Copy an example environment file only if your local `.env` is missing. On PowerShell, use `Copy-Item .env.example .env` in place of `cp`.

```sh
cd backend
npm ci
cp .env.example .env
npm run dev
```

```sh
cd frontend
npm ci
cp .env.example .env
npm run dev
```

Open **http://localhost:5173**. The backend defaults to **http://localhost:3000** and starts in memory mode. To run Redis alone for development, see the [Redis guide](docs/REDIS.md).

### Run with Docker

Start Docker with Linux containers and Compose 2.24 or later. From the repository root:

```sh
docker compose up --build
```

Open **http://localhost:8080**. Nginx serves the frontend and proxies the same-origin backend requests. `/health` checks the frontend server and `/ready` reports backend readiness. `docker compose down` stops the stack and retains the Redis volume.

### Environment

| Location | Settings |
| --- | --- |
| `backend/.env` | `PORT`, `STORAGE_MODE`, exact `ALLOWED_FRONTEND_ORIGINS`, and `REDIS_URL` when using Redis. `REDIS_PREFIX` isolates environments. The example lists retention, capacity, rate, and logging settings. |
| `frontend/.env` | `VITE_SOCKET_URL` is the public backend origin compiled into the frontend. Leave it empty for same-origin proxying. The `VITE_SYNC_*` variables tune the interval, drift thresholds, and cooldown. |
| Root `.env` | Optional Compose settings such as `WATCH_PARTY_PORT` and `REDIS_PORT`. Compose supports an optional `backend/.env.container` for backend tuning. |

Keep actual environment files out of version control and frontend builds free of secrets. See the [complete environment reference](docs/DEPLOYMENT.md#runtime-and-build-settings).

## Architecture

```mermaid
flowchart LR
    Browser["React browser"] -->|"HTTP and Socket.IO"| Edge["Nginx or hosting edge"]
    Edge --> Node["Express and Socket.IO"]
    Node --> Rules["Validation, permissions, and room rules"]
    Rules --> Memory["Process-local storage"]
    Rules --> Redis["Redis state and leases"]
    Node <-->|"live broadcasts across instances"| Adapter["Socket.IO Redis adapter"]
    Browser -->|"media and player API"| YouTube["YouTube IFrame Player"]
```

### Create and join a room

```mermaid
sequenceDiagram
    participant Host
    participant Backend
    participant Store
    participant Guest
    Host->>Backend: POST /guest-session and authenticate socket
    Host->>Backend: create-room with display name
    Backend->>Store: Generate code and create host membership
    Backend-->>Host: Room snapshot and stable guest ID
    Host-->>Guest: Share /room/CODE
    Guest->>Backend: Authenticate and join-room
    Backend->>Store: Validate and commit membership
    Backend-->>Guest: Room snapshot and stable guest ID
    Backend-->>Host: Updated participants
```

### Synchronize playback

```mermaid
sequenceDiagram
    participant Host
    participant Server
    participant Viewer
    participant Player as Viewer iframe
    Viewer->>Server: playback-clock
    Server-->>Viewer: Server timestamp
    Host->>Server: Authorized playback action
    Server->>Server: Compute transition and increment version
    Server-->>Viewer: playback-state with version and timestamp
    Viewer->>Viewer: Estimate server time and target position
    Viewer->>Player: Cue, seek, play, or pause when needed
```

### Reconnect

A disconnect reserves the seat for the configured grace period, normally 30 seconds. The returning browser authenticates with its tab-scoped guest credential and requests `resume-room`. The backend restores the latest room snapshot. Chat is fetched separately and merged by message ID. After expiry, a connected moderator takes precedence over a participant for host succession. Redis leases allow another backend to detect a process crash and apply the grace period. [Architecture and recovery flow](docs/ARCHITECTURE.md)

## Socket contract

Authenticate with `auth.token` from `POST /guest-session`. Requests send one object and receive structured acknowledgements. The client consumes `participants`, `playback-state`, `queue-state`, `chat-message`, `room-ended`, and `guest-session-ended`. [Complete event and error reference](docs/SOCKET_EVENTS.md)

| Action | Host | Moderator | Participant |
| --- | --- | --- | --- |
| Read room state, chat, and add to queue | Yes | Yes | Yes |
| Play, pause, seek, and report the end | Yes | Yes |  |
| Change video or speed, reorder, remove from queue, and skip | Yes |  |  |
| Remove another member | Moderator or participant | Participant only |  |
| Grant or revoke moderator, transfer host, close room | Yes |  |  |
| Leave own room | Yes | Yes | Yes |

The server checks membership, role, and moderation target. Ownership transfer requires a connected target. Room switch and resume rules are documented with the event contract.

## Redis data model

Keys use `<REDIS_PREFIX>:v1:`. Room hashes hold metadata, ordered membership, playback, chat, and queue data. A set and hash index rooms and guest membership. Expiring credential and lease keys, presence records, and sorted deadline sets manage eligibility and cleanup. A shared revision guards optimistic commits. The Redis adapter distributes live events and authenticated snapshots repair missed updates. [Key layout and concurrency](docs/REDIS.md#storage-and-transactions)

## Security

Guest identities use server-issued bearer credentials with expiry and revocation. Browser origins are checked separately from authentication. The backend validates request shapes and checks permissions before changing room state. Chat renders as text. Production operation requires HTTPS/WSS, trusted proxies, and private authenticated Redis. Invitations allow anyone who obtains the room code to attempt entry. [Security controls and open limitations](docs/SECURITY.md)

## Testing and measured performance

- **Backend** `npm test` in `backend`. Set `REDIS_TEST_URL` to run the Redis cases.
- **Frontend** `npm run lint`, `npm test`, `npm run build`, and `npm run test:e2e` in `frontend`. Install the Playwright browsers first.
- **Container stack** `npm run test:compose` in `backend` with Compose running. Run `npm run test:load` for the loopback workload. [Testing guide](docs/TESTING.md)

In earlier recorded 15-second local trials with 100 clients and about 13.3 accepted actions per second, one memory backend delivered 2,000 of 2,000 expected broadcasts with playback/chat p95 of **4.12/6.01 ms**. Two Redis-backed processes delivered 2,000 of 2,000 in each of two runs, with p95 ranges of **36.22–40.21 ms** for playback and **22.36–46.23 ms** for chat. The workstation, fixed traffic rate, and Redis configuration bound these observations. Production capacity and real video drift remain unmeasured. [Measured performance report](docs/PERFORMANCE.md)

## Limits and future work

- Guest-session bans apply to the credential. Account identity, authenticated invite codes, and persistent chat are future options.
- The Redis implementation targets one primary endpoint. A global revision can produce contention across unrelated rooms. Per-room revisions and Redis failover testing are future work.
- Authorized browsers report video completion. An unavailable or restricted embed may need a host skip. Autoplay, ads, buffering, and keyframe seeks can cause temporary drift. [Synchronization details](docs/SYNCHRONIZATION.md)
- Hosted TLS, protected release execution, broader accessibility testing, and a production soak test remain open. [Final audit](docs/FINAL_AUDIT.md)

## Attribution and licensing

The project credits **Pari Tiwari**. Videos stream through the YouTube IFrame Player API, and rights to embedded videos remain with their respective owners. The backend manifest declares ISC. A repository-wide license grant and individual artwork terms are unverified in this checkout. [Project author](https://github.com/Pari-t23) · [YouTube IFrame Player API](https://developers.google.com/youtube/iframe_api_reference)

[Interview preparation and demo](docs/INTERVIEW_PREPARATION.md)
