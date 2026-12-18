# Watch Party security audit

Review date 2026-12-15. Scope covers the React client, Express endpoints, Socket.IO transport and handlers, guest sessions, room management, chat, playback, queue, and npm lockfiles. Findings below come from code review, dependency advisories, and local regression tests. They do not constitute a penetration test or a production configuration review.

## Confirmed findings and fixes

| Severity | Confirmed issue | Affected files | Implemented fix |
| --- | --- | --- | --- |
| High | A client could make repeated session and connection attempts, probe room codes, or generate sustained room, queue, and playback traffic. Chat was the only feature with a dedicated application rate limit. | `backend/app.js`, `backend/socketServer.js`, `backend/socketHandler.js`, `backend/roomChat.js` | Limit session creation and connection attempts by IP. Apply IP and guest quotas to room creation and join attempts, including unsuccessful lookups. Limit playback and queue actions and all other socket packets. Preserve the rolling chat quota and duplicate receipts. |
| High | Room and guest stores lacked total caps. Transport messages could exhaust a larger buffer than the application needed. | `backend/config.js`, `backend/guestSessions.js`, `backend/roomManager.js`, `backend/socketServer.js` | Cap rooms and sessions, tune participants, history, queue size, and incoming transport bytes, and close idle, unauthenticated Socket.IO connections sooner. |
| Medium | Validation was split across handlers and services. A structurally valid request could carry an unreasonable seek or video duration. | `backend/socketHandler.js`, `backend/playbackService.js`, `backend/roomChat.js`, `backend/videoQueue.js` | Project allowed fields for every socket event and auth payload. Validate shape, identifiers, versions, lengths, playback rates, and positions and durations through 86,400 seconds. Incoming timestamps and authorship fields cannot write server state. |
| Medium | Valid bearer credentials expired, but guests had no way to invalidate an issued credential before expiry. The raw token also remained in the authenticated socket's handshake object. | `backend/guestSessions.js`, `backend/socketServer.js`, `frontend/src/socket.js`, `frontend/src/pages/Home.jsx` | Remove handshake auth after use, validate the active session before each request, and add an authenticated self-revocation event and **End guest session** action. Revocation removes the membership and rejects subsequent reuse. The browser clears revoked, expired, or replaced credentials. |
| Medium | A guest could use the same name as another member or use the system's display name. | `backend/roomManager.js`, `backend/roomChat.js`, `backend/socketHandler.js` | Reserve `System`, normalize names, reject hidden control characters, and reject case-insensitive duplicate names inside each room. Roles and author IDs come from authenticated server records. |
| Medium | Unexpected socket handler failures had no common safe acknowledgement. Express used its default error handling and exposed its default server header. | `backend/socketHandler.js`, `backend/app.js`, `backend/server.js`, `frontend/src/roomRequests.js` | Return stable application error codes and generic internal-error messages. Log only the server-defined operation label. Add JSON error responses and API security headers. |
| Low | The explicit origin check ran on the initial Engine.IO handshake. Later transport requests lacked an equivalent check for a supplied browser origin. | `backend/app.js`, `backend/socketServer.js` | Apply exact, environment-based origin checks on API and Engine.IO requests, including polling and upgrade paths. Authenticated room access still requires a bearer credential and authorized membership. |
| Critical by advisory rating | Both lockfiles contained packages with known public advisories. Actual exposure varies by dependency and whether the affected code runs in production. | `backend/package-lock.json`, `frontend/package.json`, `frontend/package-lock.json` | Update the vulnerable resolved dependencies in both lockfiles and patch the pinned React Router dependency. See the counts below. |

## Dependency audit

| Lockfile | Original npm audit | Reviewed updates |
| --- | --- | --- |
| Backend | 9 affected dependency entries, including one critical, five high, and three moderate | 0 findings |
| Frontend | 21 affected dependency entries, including one critical, fourteen high, four moderate, and two low | 0 findings |

Examples include `proxy-addr`, `engine.io`, `socket.io-parser`, and `ws` on the backend, and React Router, Vite, PostCSS, and development tooling on the frontend. The staged changes patched React Router from `7.18.0` to `7.18.7`, resolved patched Vite and PostCSS versions within their existing ranges, and updated affected transitive packages. Resolution ran without `--force` and with package lifecycle scripts disabled. Counts are affected dependency entries reported by the public npm registry, not counts of distinct CVEs or findings in the Node.js runtime. [npm audit documentation](https://docs.npmjs.com/cli/v11/commands/npm-audit/) · [proxy-addr advisory](https://github.com/advisories/GHSA-jqcg-44mw-7w3h)

## Threat review and residual risks

- **Cross-site WebSocket use and CSRF.** Authentication uses an explicit bearer token in the Socket.IO auth payload. The browser does not automatically attach a session cookie to cross-site requests. The HTTP endpoint issues an anonymous credential and takes no body. A foreign browser origin is blocked at HTTP and Engine.IO boundaries. Requests without an Origin header remain supported for same-origin requests and native clients. Origin and CORS are browser controls. A native client can present arbitrary headers, so authentication, authorization, and rate limits remain essential. [Socket.IO CORS documentation](https://socket.io/docs/v4/handling-cors/) · [OWASP WebSocket guidance](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html)
- **XSS and key handling.** Chat, oEmbed titles, names, and errors render as React text. No user HTML sink or prototype-pollution write was found in the reviewed application code. Request validation rejects non-record shapes and reserved object keys and constructs a fresh object from known fields. Unknown fields, including nested values, are never merged into application state. Top-level membership, queue, history, and rate lookups use maps or server-defined identifiers. [OWASP XSS prevention guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)
- **Bearer credential limits.** The backend stores SHA-256 token digests. The browser keeps the bearer in tab-scoped session storage to recover after refresh. An XSS flaw, compromised browser or extension, or someone who obtains a valid token can still use it until revocation or expiry. A newer authenticated socket replaces the old connection. Display names are local labels and can still be imitated with visually similar characters or claimed in another room. [OWASP session management guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- **Abuse and persistence.** In-memory quotas and rooms reset on server restart and run independently in separate processes. Shared IPs share their quota, and distributed clients can present different IPs. Invitation codes grant entry to a room. Moderation bans bind to a guest credential and expire with it. Use upstream traffic limits for public deployment.
- **Playback trust.** The server validates the video ID, playback version, duration bounds, and projected position. The duration remains a report from an authorized player's browser. Live streams and timelines beyond 24 hours can require manual host intervention.

## Limits

| Environment setting | Default | Scope |
| --- | --- | --- |
| `ROOM_CAPACITY`, `MAX_ROOMS` | 10, 500 | Members per room and rooms per process, including rooms in the inactivity grace period |
| `CHAT_HISTORY_LIMIT`, `QUEUE_CAPACITY` | 100, 20 | Recent messages and upcoming videos per room |
| `MAX_GUEST_SESSIONS`, `GUEST_SESSION_TTL_MS` | 10,000, 43,200,000 | Guest sessions per process and 12-hour default expiry |
| `SOCKET_MAX_PAYLOAD_BYTES` | 16,384 | Incoming Engine.IO message limit in bytes |
| `RATE_CONNECTION_PER_MINUTE`, `RATE_SESSION_PER_MINUTE` | 60, 20 | Separate transport and authentication quotas per IP, and HTTP session issuance per IP |
| `RATE_CREATE_PER_MINUTE`, `RATE_CREATE_IP_PER_MINUTE` | 6, 30 | Room creation attempts per guest and per IP |
| `RATE_JOIN_PER_MINUTE`, `RATE_JOIN_IP_PER_MINUTE` | 20, 80 | Join and resume attempts per guest and per IP |
| `RATE_PLAYBACK_PER_MINUTE`, `RATE_QUEUE_PER_MINUTE` | 120, 30 | Playback requests and queue edits per guest. Skip uses both. |
| `RATE_QUEUE_READ_PER_MINUTE`, `RATE_SOCKET_EVENTS_PER_MINUTE` | 240, 400 | Queue metadata lookups and overall packets per guest |
| `RATE_CHAT_PER_TEN_SECONDS` | 5 | Accepted chat messages per guest in a rolling ten-second window |

Except for the rolling chat quota, activity limits use fixed one-minute windows. A rate-limited HTTP session request returns 429 and `Retry-After`. Socket requests that support acknowledgements return `RATE_LIMITED` or `CHAT_RATE_LIMITED` with `error.retryAfterMs`. Oversize transport packets can close the socket before an application acknowledgement.

## HTTPS deployment

1. Use a supported, patched Node.js LTS release, such as Node.js 24, for production. Terminate HTTPS at a controlled reverse proxy and keep the backend port private if it relies on that proxy. Set `NODE_ENV=production` to enable HSTS on API responses. Serve the frontend over HTTPS as well. [Node.js release status](https://nodejs.org/en/about/previous-releases)
2. Set `ALLOWED_FRONTEND_ORIGINS` to the exact HTTPS browser origin, including any nondefault port. Build with an HTTPS `VITE_SOCKET_URL` or use a same-origin proxy. Socket.IO then uses HTTPS polling and WSS for WebSocket transport. Proxy `/socket.io/`, including upgrades, and `/guest-session`.
3. Keep `TRUSTED_PROXY_IPS` unset for direct traffic. When using a reverse proxy, set it to the exact address of the directly connected proxy only. Configure that proxy to overwrite `X-Forwarded-For` with the client address it trusts, or append its observed address as the final entry. Never forward a client-controlled value as the final entry. Configure proxy access logs to omit auth payloads, credentials, and sensitive headers.
4. Apply the frontend CSP at the production static host. The backend policy is for API and transport responses. A frontend policy should allow scripts from the app and YouTube's documented embed origins, frames from `https://www.youtube.com` and `https://www.youtube-nocookie.com`, thumbnails from `https://i.ytimg.com`, and connections to the exact HTTPS and WSS backend origins. Set `object-src 'none'`, `base-uri 'none'`, and `frame-ancestors 'none'`. Keep an origin-only cross-site referrer so the YouTube player can identify its embedder. Verify the deployed policy against the real iframe and upgrade path. [YouTube embedding requirements](https://developers.google.com/youtube/terms/required-minimum-functionality)

## Verification

- 50 backend tests covered malformed input, unauthorized roles, cross-room requests, rate limits, oversized packets, guest expiry and revocation, and room and guest capacity boundaries.
- 70 frontend tests, ESLint, and the production frontend build passed. The frontend test suite passed with threaded workers after a worker startup timeout in the Windows fork pool.
- A local Chrome run used the built frontend and a YouTube test player to verify room-connected playback, plain-text chat, queue updates, and guest session renewal. A hosted TLS termination path and the live YouTube iframe were outside this verification.
