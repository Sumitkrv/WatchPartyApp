# Playback synchronization

## Authoritative timeline

`backend/playbackService.js` stores `{ videoId, isPlaying, currentTime, updatedAt, playbackRate, version }`. `currentTime` is an anchor in seconds. `updatedAt` is server time in epoch milliseconds. A running timeline projects from that anchor:

```text
elapsed = isPlaying ? max(0, serverNow - updatedAt) / 1000 : 0
position = currentTime + elapsed * playbackRate
```

The backend clamps projected position to 86,400 seconds and prevents the update timestamp from moving backward. Memory mode uses a server-local monotonic clock anchored to its epoch time origin. Redis transactions use Redis time so different processes share an anchor. A successful action advances the playback version. Ordinary commands use server commit order. Seek replaces the anchor, pause freezes the projected position, play resumes it, and rate changes re-anchor before applying the new rate. Video changes start the selected video at zero with speed 1.

## Clock estimate and reconciliation

The browser records monotonic send and receive times around `playback-clock`. It retains the last five samples and uses the shortest round trip:

```text
rtt = receivedAt - sentAt
offset = serverTime - (sentAt + receivedAt) / 2
estimatedServerNow = performance.now() + offset
```

The shortest sample reduces exposure to queuing delay. Asymmetric paths still bias the estimate. The client probes on connection and every 15 seconds in an active room. Playing snapshots wait for a valid estimate. Paused snapshots use their anchor directly. The client clamps its projected position to a known positive media duration when available.

`useYouTubePlayer` shares one API loader, creates an iframe after mounting, and retains authoritative state before readiness. The hook owns the player, visibility observer, readiness timeout, and drift interval. Cleanup destroys the player and cancels those resources. `createPlaybackSync` ignores older versions, cues the authoritative video, and reconciles local mode, rate, and position.

| Default | Value |
| --- | --- |
| Reconciliation interval | 1 second |
| Drift threshold while playing | 0.75 seconds |
| Drift threshold while paused | 0.25 seconds |
| Correction cooldown | 2 seconds, with overrides for a new version or manual sync |
| Manual sync seek threshold | 0.05 seconds |
| Player readiness timeout | 15 seconds |
| Video loading timeout | 8 seconds |
| Playback-start assistance prompt | 5 seconds without a successful start |
| Prolonged buffering recovery | 10 seconds before offering a restart through Sync Now |

Native YouTube controls affect the local iframe and are reconciled on later ticks. Room buttons send authorized commands. Unsupported playback speeds fall back to normal speed with seek correction. Buffering defers normal reconciliation. Hidden players wait to start automatically, and autoplay-blocked viewers get a local user-action prompt. [YouTube IFrame API](https://developers.google.com/youtube/iframe_api_reference)

Once the iframe reports the requested video, a playing room can start it from either the unstarted or cued state. Position correction waits until playback begins. The client avoids repeatedly sending start commands while one is pending and offers a local start button if the player stalls or the browser blocks autoplay. After prolonged buffering, Sync Now can re-cue the authoritative position once. The local start action does not send a shared playback command.

A local live-player smoke check after this startup fix confirmed that an actual public YouTube embed played and reached Synchronized in Edge. Multi-viewer media drift remains unmeasured.

## Queue advancement

A host can skip with the current video ID, playback version, and queue version. A host or moderator reports a natural end with the current video ID, playback version, and bounded reported duration. The backend requires a playing state and a projected position within 0.5 seconds of that reported end. The client uses a 0.25-second end window and lets the iframe finish naturally. If several clients report the same version, the first accepted transition updates playback, so later reports for that version are stale. With a next item, consuming it and starting its playback happen in one room transition.

Transient storage and request failures retry the same end report while the member can still report it and the snapshot remains current. Stale versions stop that attempt. If playback is unavailable or no authorized player can report the end, a host can skip manually.

## Limits

YouTube controls media, actual duration, ads, buffering, autoplay, and keyframe seek precision. The server validates a completion report against its timeline and bounds, while the duration itself comes from an authorized player's browser. Actual viewing drift under production network and video conditions remains unmeasured. Unit and browser suites exercise the reconciliation algorithm with controlled clocks and mocked players. The local load benchmark measures Socket.IO actions and broadcasts. [Testing guide](TESTING.md) · [Performance report](PERFORMANCE.md)
