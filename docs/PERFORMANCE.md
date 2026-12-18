# Local performance evaluation

Measured on December 17, 2026, using a Windows 10.0.26300 machine with a 13th Gen Intel Core i5-1334U, 12 logical CPUs available to Node.js, 15.7 GiB of RAM, and Node.js 20.20.2. The client driver and backend processes shared the workstation. Redis 8.0.5 ran in local Ubuntu on WSL, with AOF and periodic snapshot persistence disabled. These runs use loopback WebSocket traffic and a 15-second traffic window after connection and room setup. The [testing guide](TESTING.md) describes the traffic, fault injection, and reproduction commands.

## Confirmed setup bottleneck

The first two-backend, 100-client run issued 100 credentials, connected 99 sockets, and joined 88 guests. It returned 12 `STORAGE_UNAVAILABLE` errors during setup. The next run exposed exhausted transaction retries as `STORAGE_BUSY` while retaining the original read and retry behavior. All 100 sockets connected, 90 guests joined, and 10 joins returned `STORAGE_BUSY`. In both runs, every expected playback and chat delivery reached the guests who joined.

The global Redis revision caused transactions for different rooms to invalidate one another during concurrent setup. Combining the revision and room reads and adding randomized backoff yielded 99 and 100 successful joins in two further attempts. The final change also reads guest presence in the snapshot, reducing the transaction to a read and a compare-and-commit call. It bounds retries to 32 attempts and a 1.8-second window for starting another attempt. Redis connectivity loss still returns `STORAGE_UNAVAILABLE`. A dedicated backend integration test covers simultaneous room setup on two instances.

## Automated verification

| Check | Result |
| --- | --- |
| Backend Node.js tests with Redis enabled | 64 passed, including 7 Redis cases |
| Frontend Vitest tests | 74 passed |
| Playwright journey | 2 passed, using Edge's Chromium engine and Firefox |
| Frontend ESLint and Vite production build | Passed |

The browser suite used the real Socket.IO backend and a mocked YouTube IFrame Player API. Real media playback, browser autoplay policy, and YouTube latency remain outside the browser suite.

## Measured traffic and connection results

The seven runs below completed their configured traffic and delivery checks with zero errors. All planned clients connected and joined. Measured traffic windows were 15.002–15.011 seconds. Each 100-client run had 10 rooms, accepted 150 playback and 50 chat actions, and delivered all 2,000 expected broadcasts. Each 10-client run had one room, accepted 15 playback and five chat actions, and delivered all expected broadcasts.

| Scenario | Connected / joined | Accepted actions/s | Received / expected broadcasts | Handshake / room setup p95 (ms) | Playback / chat broadcast p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Memory, 10 | 10/10 | 1.33 | 200/200 | 70.72 / 9.72 | 11.40 / 14.80 |
| Memory, 100 | 100/100 | 13.32 | 2000/2000 | 119.86 / 28.79 | 4.12 / 6.01 |
| Redis, 10 | 10/10 | 1.33 | 200/200 | 85.89 / 37.99 | 54.62 / 40.92 |
| Redis, 100 | 100/100 | 13.33 | 2000/2000 | 269.91 / 172.76 | 40.21 / 46.23 |
| Redis, 100 repeat | 100/100 | 13.32 | 2000/2000 | 256.16 / 133.64 | 36.22 / 22.36 |
| Memory, 10 with fault | 10/10 | 1.33 | 197/197 | 205.25 / 95.05 | 47.80 / 48.33 |
| Redis, 10 with fault | 10/10 | 1.33 | 197/197 | 225.29 / 110.54 | 63.30 / 76.93 |

| Scenario | Backend CPU (% of one core) | Backend sampled peak RSS (MiB) | Event-loop delay p95 (ms) | Event-loop delay max (ms) | Redis CPU (s) / sampled RSS (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Memory, 10 | 1.52 | 62.17 | 16.31 | 44.70 | — |
| Memory, 100 | 7.19 | 72.82 | 16.20 | 18.38 | — |
| Redis, 10 | 1.73 / 2.43 | 66.23 / 63.59 | 16.38 / 16.33 | 24.71 / 24.25 | 0.15 / 15.79 |
| Redis, 100 | 13.79 / 6.49 | 92.85 / 75.78 | 20.28 / 20.32 | 26.12 / 34.01 | 0.40 / 15.91 |
| Redis, 100 repeat | 14.29 / 6.18 | 93.80 / 76.34 | 20.38 / 19.30 | 27.07 / 26.95 | 0.40 / 15.77 |
| Memory, 10 with fault | 3.04 | 59.81 | 16.18 | 22.27 | — |
| Redis, 10 with fault | 2.02 / 2.74 | 64.10 / 63.48 | 16.41 / 16.29 | 24.44 / 23.97 | 0.13 / 15.75 |

Backend resource pairs list the two processes in order. Redis CPU is the process CPU time consumed over the measurement interval. Event-loop measurements include the monitor's 10 ms sampling interval. [Node.js performance hooks](https://nodejs.org/api/perf_hooks.html)

## Network interruption

One guest used a 40 ms one-way TCP delay and lost its transport for 1.5 seconds. Recovery timing starts after the offline interval, when the guest initiates its reconnect. The interrupted guest in each run recovered the authoritative playback state and received the expected live deliveries while online. The delayed-client p95 uses 13 playback and four chat samples per scenario.

| Scenario | Reconnect through room resume (ms) | Delayed-client playback / chat p95 (ms) | Recovered playback version |
| --- | ---: | ---: | ---: |
| Memory, 10 with fault | 281.67 | 62.08 / 91.76 | 4 |
| Redis, 10 with fault | 312.61 | 95.20 / 110.85 | 4 |

## Remaining limitations

Redis showed higher setup and delivery tail latency than memory in the 100-client runs. These measurements include the Redis and WebSocket paths, WSL transport, and client scheduling. They cannot attribute the latency gap to a single layer. The shared revision still allows unrelated rooms to contend during concurrent mutations. Short, paced, same-host runs with Redis persistence disabled give no production capacity estimate. Long-running traffic, TLS, HTTP polling, cross-host deployments, and Redis persistence and failover under load remain unmeasured.
