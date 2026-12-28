# Run and deploy Watch Party

## Run the complete stack locally

Start Docker Engine or Docker Desktop with Linux containers and Docker Compose 2.24 or later. At the project root, run the following.

```sh
docker compose up --build
```

Open `http://localhost:8080`. Nginx serves the built React app and proxies guest sessions and Socket.IO to Node on the same origin. Compose starts Redis first, waits for backend readiness, and then starts Nginx. The frontend port and the development Redis port bind to loopback. The backend is reachable through Nginx and the Compose network.

Copy the root `.env.example` to `.env` to change local Compose defaults. For example, set `WATCH_PARTY_PORT=8081`, then open `http://localhost:8081`. Compose derives its default browser origins from that port. With a custom allowed-origin list, include the URL you actually use. To override service limits or logging in Compose, put those settings in an optional `backend/.env.container`. Compose owns the backend port, Redis URL, storage mode, Redis prefix, frontend origins, and trusted proxy address. Recreate the service after changing its environment.

```sh
docker compose ps
docker compose logs --tail=100 backend frontend redis
docker compose down
```

The Redis volume survives `docker compose down`. Redis uses AOF with `appendfsync everysec` and `noeviction`. A crash can lose roughly the last second of writes. For hosted Redis persistence and backups, see [Redis configuration](REDIS.md) and [Redis persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/).

### Verify the stack

With the stack running, use `curl -i http://localhost:8080/health` for Nginx liveness and `curl -i http://localhost:8080/ready` for backend readiness. From `backend`, run `npm ci` and `npm run test:compose`. The smoke test checks invitation routes, built assets, the polling-to-WebSocket upgrade, and room creation with Redis. Set `COMPOSE_TEST_URL` to the loopback URL if you changed the frontend port. For a browser check, create a room, open its invitation in another browser profile, and confirm both guests see chat and shared playback updates.

## Develop without Docker

Use Node.js 24 LTS. In `backend`, run `npm ci`, copy `.env.example` to `.env` if needed, and run `npm run dev`. In `frontend`, follow the same steps. Open `http://localhost:5173`. The backend listens on `3000` by default and memory mode needs no Redis service. To use Redis with a separate local backend, follow the [Redis local setup](REDIS.md). [Node.js releases](https://nodejs.org/en/about/previous-releases)

## Runtime and build settings

| Setting | Purpose |
| --- | --- |
| `NODE_ENV` | Set `production` on the hosted backend. The backend image sets it by default. |
| `PORT` | Backend listener, typically assigned by the platform. Defaults to `3000`. Compose uses the internal port `3000`. |
| `ALLOWED_FRONTEND_ORIGINS` | Comma-separated browser origins including scheme and nondefault port. Set this to the public frontend origin in production. Enter origins without paths or trailing slashes. |
| `STORAGE_MODE` | `memory` for single-process development. Set `redis` for persistent shared room state. |
| `REDIS_URL` | Required in Redis mode. Use the hosted service's private `rediss://` URL and pass it as a runtime secret. Local Compose uses `redis://redis:6379`. |
| `REDIS_PREFIX` | Key namespace, default `watch-party`. Share one prefix across instances of the same environment and use a different one for staging. |
| `TRUSTED_PROXY_IPS` | Comma-separated exact addresses of immediate proxies that set a trustworthy client IP. Direct connections can leave it empty. Compose sets it to Nginx's fixed edge-network IP. |
| `LOG_INTERVAL_MS` | Aggregate JSON log interval in milliseconds. Defaults to `60000`. Use `0` to disable summaries. |
| `RECONNECT_GRACE_MS`, `ROOM_INACTIVITY_MS`, `GUEST_SESSION_TTL_MS` | Reconnect, abandoned-room, and guest-session lifetimes. |
| `ROOM_CAPACITY`, `MAX_ROOMS`, `MAX_GUEST_SESSIONS`, `CHAT_HISTORY_LIMIT`, `QUEUE_CAPACITY`, `SOCKET_MAX_PAYLOAD_BYTES` | Backend capacity and payload limits. |
| `RATE_CONNECTION_PER_MINUTE`, `RATE_SESSION_PER_MINUTE`, `RATE_CREATE_PER_MINUTE`, `RATE_CREATE_IP_PER_MINUTE`, `RATE_JOIN_PER_MINUTE`, `RATE_JOIN_IP_PER_MINUTE`, `RATE_PLAYBACK_PER_MINUTE`, `RATE_CHAT_PER_TEN_SECONDS`, `RATE_QUEUE_PER_MINUTE`, `RATE_QUEUE_READ_PER_MINUTE`, `RATE_SOCKET_EVENTS_PER_MINUTE` | Backend rate limits. See `backend/.env.example` for defaults. |
| `VITE_SOCKET_URL` | Public backend origin compiled into the frontend. Leave it empty for same-origin proxying. For a separate backend host, set its HTTPS origin before building. |
| `VITE_SYNC_INTERVAL_MS`, `VITE_SYNC_PLAYING_THRESHOLD_SECONDS`, `VITE_SYNC_PAUSED_THRESHOLD_SECONDS`, `VITE_SYNC_SEEK_COOLDOWN_MS` | Optional frontend build-time synchronization tuning. See `frontend/.env.example` for defaults. The Compose image uses those default values. |
| `WATCH_PARTY_PORT`, `REDIS_PORT` | Host-side Compose ports, default `8080` and `6379`. |
| `WATCH_PARTY_PROXY_SUBNET`, `WATCH_PARTY_PROXY_IP`, `WATCH_PARTY_DYNAMIC_IP_RANGE` | Compose edge-network addresses. If the subnet conflicts with another local network, set all three together. Keep the proxy address inside the subnet and outside the automatic allocation range. |

Keep credentials in the hosting platform's secret store or in a local ignored environment file. Browser build variables are public. Docker build contexts exclude actual environment files.

## Production topology

1. **Redis service.** Provision a private, authenticated Redis primary with backups and the persistence settings your recovery objective requires. Use TLS for the backend connection and set `noeviction`. Keep the Redis configuration and prefix consistent across backend replicas.
2. **Backend host.** Deploy the `backend` Dockerfile, or use `npm ci --omit=dev` and `npm start` in `backend`. Choose a service that supports long-lived WebSocket connections, HTTP long polling, and graceful termination. Supply the required runtime settings and use `/ready` for load-balancer admission and `/health` for process liveness. Stop sending traffic to instances that fail readiness. Give them at least 30 seconds to terminate. The CLI handles `SIGTERM` and `SIGINT`, stops accepting new guest sessions and socket handshakes, and releases transport state before disconnecting from Redis.
3. **Frontend host.** For a static host, run `npm ci` and `npm run build` in `frontend`, with `VITE_SOCKET_URL` set to the backend HTTPS origin. Publish `dist` and configure an HTML fallback for client-side routes like `/room/ABC234`. Keep missing assets as `404`. For a same-origin deployment, serve the frontend through Nginx and route `/guest-session` and `/socket.io/` to the backend. The supplied Nginx container is configured for the Compose DNS and upstream. Adapt its resolver and backend address for a different network.
4. **TLS and traffic.** Terminate HTTPS on the hosting platform or a trusted edge proxy. Redirect HTTP to HTTPS at the edge. Browser Socket.IO upgrades then use WSS. Forward the `/socket.io/` path and its query as-is with HTTP/1.1 and `Upgrade` and `Connection` headers. Disable buffering on the Socket.IO path. Nginx uses 75-second upstream read and send timeouts, above Socket.IO's default 25-second ping interval plus its 20-second ping timeout. Configure every intermediate proxy with an idle timeout that allows the heartbeat. Exclude `/guest-session` and `/socket.io/` from CDN caching. [Socket.IO reverse proxy guide](https://socket.io/docs/v4/reverse-proxy/)
5. **Multiple backend instances.** Enable session affinity for Engine.IO HTTP long polling. Each connection's polling requests and upgrade must reach the instance that established the transport. Redis shares room state and broadcasts across instances. The transport session still lives on one instance. A WebSocket-only configuration can avoid polling affinity if both the deployment and clients are configured for it. For separate frontend and backend hosts, use an affinity mechanism that works with the applicable cross-origin cookie rules and Socket.IO client credentials settings. Prefer a same-origin edge for cookie-based affinity with the supplied client. [Socket.IO multi-node deployment](https://socket.io/docs/v4/using-multiple-nodes/)

For forwarded client IPs in production, let the trusted immediate proxy set the final `X-Forwarded-For` address from a source it validates. If a managed proxy sits in front of Nginx, configure Nginx's real-IP handling for the provider's published addresses before forwarding client IPs to the backend. [Security audit](SECURITY-AUDIT.md)

## Vercel frontend

Set the Vercel project's Root Directory to `frontend`, the Framework Preset to Vite, the Build Command to `npm run build`, and the Output Directory to `dist`. The included `frontend/vercel.json` serves the SPA for `/room` and `/room/...` requests.

Set `VITE_SOCKET_URL` in the Vercel environment to the public HTTPS origin of the running backend. Add the exact frontend origin, such as `https://watch-party-app-iota.vercel.app`, to the backend's `ALLOWED_FRONTEND_ORIGINS`. Add any preview origins you use for testing to the appropriate backend allowlist. Apply backend environment changes and deploy a new frontend build for changes to `VITE_SOCKET_URL` to take effect.

## CI and optional deployment

CI uses Node 24 and the two lockfiles. Every push and pull request runs Redis-backed integration tests, frontend lint, unit tests, a production build, both Playwright engines with a mocked player, and `npm audit --audit-level=high` for each package. The container job runs after those checks, builds the Compose stack, verifies the live proxy and readiness, and checks graceful shutdown.

The **Deploy production** workflow runs by manual dispatch on the default branch. It requires the confirmation input and runs the reusable CI workflow on the selected commit before the deployment job. Configure a GitHub environment named `production` with required reviewers and branch restrictions where available. Add environment variables `DEPLOY_ENABLED=true` and `DEPLOY_HOOK_URL`, and the environment secret `DEPLOY_HOOK_TOKEN`. [GitHub deployment environments](https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-deployments/managing-environments-for-deployment)

The HTTPS endpoint must be a release controller you authorize. It receives a bearer-authenticated JSON POST containing `repository` and the tested `sha`. Have it deploy that exact version of both artifacts, apply runtime secrets, and gate traffic on the readiness check. A successful workflow response marks acceptance of the release request. Check the controller and the public site for rollout completion. A hosted release can also use immutable artifacts and the same manual checks without a webhook.

## Troubleshoot and roll back

Backend stdout and stderr emit JSON with `timestamp`, `level`, and `event`. Look for `startup_failed`, `http_listener_failed`, `storage_readiness`, `request_failed`, `shutdown_complete`, and `shutdown_timeout`. Configure log retention in the host or the container log driver. Nginx access logging is disabled in the supplied image. Keep guest credentials, raw socket payloads, and chat bodies out of log collection.

`server_metrics` includes local connected sockets, acceptance and rejection counts, disconnects, socket handler errors, accepted and rejected playback actions, stale playback requests, and clock probes. Counters are cumulative per backend process. `activeRooms` counts occupied rooms, including guests reserving a seat during reconnect. In Redis mode it is a shared count, so reporting systems should avoid summing it across instances. A `null` count means the sample could not read shared storage. Playback diagnostics describe server actions. Browser media drift requires client-side investigation.

| Symptom | Check |
| --- | --- |
| Backend exits before opening its port | Inspect `startup_failed`. Verify the platform port, allowed origins, Redis URL and Redis connectivity. For `http_listener_failed`, check for a port conflict. |
| `/health` succeeds and `/ready` fails | Check backend logs. Verify Redis and its credentials and connectivity. Locally run `docker compose exec redis redis-cli ping`. |
| Invitation results in a static `404` | Load the copied `/room/...` URL in a new tab and verify the frontend host's HTML rewrite. |
| Socket connects over polling but stays there | Inspect browser network requests for the WebSocket `101` response. Verify forwarding, idle timeouts, and the client build's backend origin. `Session ID unknown` across replicas often indicates missing affinity. |
| Unexpected origin errors or a shared IP quota | Verify the exact browser origin, the proxy's trusted address, and how it sets `X-Forwarded-For`. |
| Compose reports an address or bind conflict | Check the two published loopback ports and the edge subnet. Use the root settings above and recreate this project's network. |

For rollback, retain the previous frontend artifact and backend image digest with their matching environment settings. Route traffic back to that release, check `/ready`, then test an invitation, guest session, Socket.IO upgrade, and a room action. Keep the Redis volume and key prefix in place for compatible releases. If a future release changes the storage format, check compatibility and back up Redis before switching versions. Restore a backup only as a separate, approved recovery operation.
