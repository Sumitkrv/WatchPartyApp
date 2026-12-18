# Testing Watch Party

Use the Node.js LTS release recommended in the [README](../README.md). Install dependencies with `npm ci` in `backend` and `frontend`. Each suite starts its own test services. Stop other applications listening on the Playwright test ports, 4177 and 4178, before running browser tests.

## Unit and integration suites

| Directory | Command | Scope |
| --- | --- | --- |
| `backend` | `npm test` | All Node.js tests. Redis cases report skipped until `REDIS_TEST_URL` is set. |
| `backend` | `npm run test:unit` | Domain and security tests for room codes, membership, roles, credentials, playback, queues, validation, rate limits, and metadata. |
| `backend` | `npm run test:integration` | Real HTTP and Socket.IO clients covering room lifecycle, playback, chat, queues, recovery, authorization, and concurrent mutations. |
| `backend` | `npm run test:compose` | Live smoke test of the running Docker stack, including invitation routing and the polling-to-WebSocket upgrade. See the [deployment guide](DEPLOYMENT.md). |
| `frontend` | `npm test` | Vitest tests covering URL parsing, clock estimates, version reconciliation, component forms and states, and player and socket lifecycles. |
| `frontend` | `npm run lint` and `npm run build` | Code checks and the production build. |

To include Redis, start it with `docker compose up -d redis` from the project root, then run these commands in the backend directory on PowerShell.

```powershell
$env:REDIS_TEST_URL = 'redis://127.0.0.1:6379'
npm.cmd test
```

On Bash, use `REDIS_TEST_URL=redis://127.0.0.1:6379 npm test`. Use a dedicated local test Redis. Integration tests create unique key prefixes, use ephemeral backend ports, and clean up their own state. The outage case interrupts a private TCP relay and leaves Redis running for the other tests.

## Browser tests

From `frontend`, run `npx playwright install chromium firefox`, then `npm run test:e2e`. Playwright starts an isolated backend and Vite using loopback, then runs the journey in Chromium and Firefox. To use a local Edge installation for Chromium, set `PLAYWRIGHT_CHROMIUM_CHANNEL=msedge` and run `npm run test:e2e -- --project=chromium`. The failure trace is saved under `test-results`. [Playwright browser installation](https://playwright.dev/docs/browsers) · [Playwright test servers](https://playwright.dev/docs/test-webserver)

The test uses separate browser sessions for a host, moderator, and participant. It exercises the real application routes, invitation copy and join, permission UI, Socket.IO connection, playback actions, chat, queue, role transfer, browser refresh, and a WebSocket interruption. The IFrame Player API and clipboard are stubbed in the browser. Browser requests outside the test services are blocked, and the backend returns the metadata fallback. The playback assertions verify how the app drives the player API. For actual media, manually open a permitted YouTube video from the normal app in two tabs and check that it loads, plays, pauses, seeks, and retains YouTube controls. Real media decoding, embedding policy, and autoplay are outside the deterministic browser suite.

The layout test checks overflow and minimum player size at 360, 768, and 1280 pixels and verifies keyboard focus and activation for the sidebar tabs. See the [final audit](FINAL_AUDIT.md#final-verification) for the latest observed verification results.

## Local performance runs

Run from `backend`. The driver uses the production Socket.IO client library so it can measure acknowledgements, correlate delivered broadcasts, and resume an authenticated guest. It spawns one memory backend or two Redis backends on ephemeral loopback ports. Network traffic stays between the driver, those backends, and loopback Redis. Start at 10 clients and only move to 100 after the first run completes successfully. Each room holds up to ten guests, with traffic staggered across rooms and guests alternating between nodes in Redis mode.

```powershell
npm.cmd run test:load -- --mode memory --clients 10 --seconds 15
npm.cmd run test:load -- --mode memory --clients 100 --seconds 15
$env:REDIS_TEST_URL = 'redis://127.0.0.1:6379'
npm.cmd run test:load -- --mode redis --clients 10 --seconds 15
npm.cmd run test:load -- --mode redis --clients 100 --seconds 15
npm.cmd run test:load -- --mode memory --clients 10 --seconds 15 --faults
npm.cmd run test:load -- --mode redis --clients 10 --seconds 15 --faults
```

The first room guest issues one seek per second. A rotating guest sends a chat message every third second. Clients issue sessions and join during warm-up. The main traffic interval starts after that. Test backends raise connection, session, and shared joining limits so clients from the single driver IP can connect. Tests still use real authentication, authorization, and rate-limiting paths. Fault runs delay one guest's TCP traffic by 40 ms in each direction and close its transport for 1.5 seconds. Recovery time runs from initiating reconnection through the room-resume acknowledgement.

The JSON output includes connection success, accepted actions per second, expected and observed fan-out, p50/p95/p99 latency, errors, and per-process CPU, sampled peak resident memory and event-loop delay. Latency starts immediately before the driver emits a request and stops on the acknowledgement or matching broadcast. The driver excludes deliberately offline clients from expected live delivery. CPU is a percentage of one logical core. Node samples event-loop delay at a 10 ms resolution. Backend CPU and delay cover active traffic plus a short drain. Redis CPU and RSS come from `INFO`. Run one scenario at a time on a quiet machine. A nonzero exit indicates a setup or recovery failure, a rejected operation, or missing expected delivery. The local driver caps a run at 100 clients and 120 seconds. [Node.js performance hooks](https://nodejs.org/api/perf_hooks.html)

See the [measured local results](PERFORMANCE.md) for the environment, numbers, and limitations.
