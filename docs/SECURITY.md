# Security

## Trust boundaries

| Boundary | Implemented controls |
| --- | --- |
| Guest identity | Anonymous bearer token generated from 32 random bytes, stable guest UUID, digest-indexed storage, expiry, and revocation. The tab stores the bearer in session storage. |
| HTTP and Socket.IO | Exact Origin allow-list, secure response headers for backend responses, explicit trusted proxy addresses, and bounded handshakes and request quotas. Native clients can supply arbitrary Origin values. Every authenticated event still needs a valid guest session. |
| Room actions | Payload projection blocks reserved keys and validates room codes, IDs, positions, versions, and content. Membership, room role, and moderation target derive from server state. Redis commits check the session and newest socket's lease. |
| Audience | Memory-mode broadcasts target the transport room. Redis-mode room broadcasts target socket IDs from the committed membership snapshot. The backend updates subscriptions after membership changes. |
| Chat and external metadata | User messages and video titles render as text. Only validated video IDs reach the fixed YouTube oEmbed origin. The title lookup rejects redirects and bounds concurrent requests, timeout, and cache size. |
| Transport and secrets | Production requires HTTPS/WSS, private authenticated Redis, and protected release configuration. Backend logs contain structured operations and aggregate metrics. Guest credentials and private chat bodies stay out of application logs. |

Guest identity establishes who is acting. Room authorization establishes what that guest may do. The username is a display name. Removing a member blocks their current credential in that room until expiry. The [event reference](SOCKET_EVENTS.md) lists sensitive actions, permissions, and their required scope.

## Open limitations and risks

- **Room access.** A room code functions as a shareable invitation. Anyone who knows it can try to join while capacity and policy allow. Room removal is guest-credential scoped. Durable identity and private invite approval are proposals.
- **Browser token exposure.** Same-origin script execution or access to the browser profile can expose the tab token. HTTPS protects the transport. Static frontend policy currently lacks a restrictive script CSP. A CSP compatible with the YouTube embed and other trusted origins needs separate browser verification before rollout.
- **Abuse controls.** Rate limits and capacity bounds reduce application-level abuse. Public network floods, abuse distributed across many IPs, and compromised client devices require controls outside this app. Proxy IP configuration affects IP-based quotas.
- **Retention and infrastructure.** Chat history is bounded in room state, but Redis AOF and infrastructure backups can retain older writes. Operators need retention, backup access controls, and separate production and staging credentials and prefixes.
- **Client-reported media end.** Host and moderator reports are checked against video ID, playback version, bounds, and expected position. There is no independent media-duration verification on the server.
- **Redis and delivery.** A single Redis primary is a dependency, and the global revision can contend during bursts. A commit can succeed before a broadcast or acknowledgement is lost. Snapshots repair current state and recover retained chat. They do not reconstruct every intermediate event.
- **Release verification.** Workflow syntax, local containers, and configuration were inspected. Hosted TLS, secret controls, and protected production rollout still need verification on the chosen platform.

Use a supervised hosting environment, dependency review, access-controlled Redis, and deployment log controls for public staging. See the historical [security audit](SECURITY-AUDIT.md) for earlier findings and the [final audit](FINAL_AUDIT.md) for the current review. [OWASP WebSocket security](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html)
