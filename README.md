# 🎬 YouTube Watch Party System

A modern, full-stack, real-time **YouTube Watch Party Web Application** allowing multiple users to watch YouTube videos in synchronized harmony. When a host or moderator plays, pauses, seeks, or changes the video, every participant in the room follows in real time.

Built with **React (Vite) + TailwindCSS** on the frontend, and an **Object-Oriented Node.js + Express + Socket.IO** architecture on the backend.

---

## 🌟 Key Features

### 1. Real-Time Playback Synchronization
- **Play & Pause Sync**: When the host or moderator pauses or resumes, all party participants' players react instantly.
- **Seek / Scrub Synchronization**: Scrubbing the video slider or jumping ±10 seconds broadcasts the seek position to all participants.
- **Change Video Sync**: Load any YouTube video via full URL, short URL, or Video ID with instant room-wide synchronization.
- **Late-Joiner State Synchronization (`sync_state`)**: When a participant joins an ongoing room, the server calculates the elapsed playback time and sends the exact video and timestamp so they start in sync without drift.
- **Manual Catch-Up ("Sync with Host")**: A dedicated one-click button for participants to re-synchronize in case of network throttle or background tab sleep.

### 2. Role-Based Access Control (RBAC) & Server-Side Enforcement
Each watch room maintains strict roles with server-side authorization:

| Role | Who Assigns | Permissions |
| :--- | :--- | :--- |
| 👑 **Host** | Auto (Room Creator) | Full control: Play, Pause, Seek, Change Video, Assign/Promote Roles, Kick Participants, Transfer Host leadership. |
| 🛡️ **Moderator** | Host | Play, Pause, Seek, Change Video. |
| 👤 **Participant** | Default for joiners | Watch only; playback controls locked. Can chat and send reactions. |

> **Security Guarantee**: Role enforcement is handled on the backend in `socketHandler.js` and `Room.js`. Any event emitted by an unauthorized client is rejected with an `error_message` notification.

### 3. Room Management & Shareable Invite Links
- **Create Party**: Auto-generates unique room codes or lets users choose custom party IDs.
- **Join Party**: Simple room code entry or **one-click direct invite links** (`?room=WATCH-XXXX`).
- **Transfer Host**: Host can pass room ownership to any active participant.
- **Remove Participant (Kick)**: Host can kick disruptive users; kicked users are notified and cleanly returned to the lobby.

### 4. Live Text Chat & Floating Animated Emoji Reactions (Bonus Features)
- **In-Room Live Chat**: Real-time messaging with participant role badges and timestamps.
- **Floating Emoji Reactions**: Participants can click ❤️, 🔥, 😂, 👏, 🍿, 🎉 to send floating animated emoji bursts over the video stream.

---

## 🏗️ Architecture & OOP Design

### Backend Object-Oriented Structure
```
backend/
├── models/
│   ├── Participant.js    # Encapsulates user state, socket ID, role, and permission checkers
│   ├── Room.js           # Manages room lifecycle, participants Map, playback state, and RBAC logic
│   └── RoomManager.js    # Singleton managing active rooms and socket-to-room mappings
├── socketHandler.js      # Decoupled WebSocket event dispatching and permission validation
├── server.js             # Express app, CORS, HTTP & Socket.IO server initialization
└── test_backend.js       # Automated test suite for backend models & RBAC
```

### Flow Diagram
```
  [ Client (Host) ]                    [ Node.js + Socket.IO Server ]               [ Client (Participant) ]
          |                                          |                                         |
          | --- join_room (isCreator: true) --------> |                                         |
          | <--- sync_state (initial video) --------- |                                         |
          |                                          | <--- join_room (isCreator: false) ------ |
          |                                          | ---- sync_state (calculated time) -----> |
          |                                          | ---- user_joined (broadcast) ----------> |
          |                                          |                                         |
          | --- play / pause / seek (time) ---------> |                                         |
          |     [Server checks: canControlPlayback?] |                                         |
          |                                          | ---- play / pause / seek --------------> |
          |                                          |                                         |
          | --- assign_role (target, "moderator") --> |                                         |
          |     [Server checks: isHost?]             |                                         |
          |                                          | ---- role_assigned --------------------> |
```

---

## 📡 WebSocket Event API Reference

| Event Name | Direction | Payload | Description |
| :--- | :--- | :--- | :--- |
| `join_room` | Client ➔ Server | `{ roomId, username, isCreator }` | User joins; assigned Host if creator/first, else Participant. |
| `leave_room` | Client ➔ Server | `{ roomId }` | User leaves room. |
| `sync_state` | Server ➔ Client | `{ playState, currentTime, videoId, hostId }` | Sends current computed playback state to client. |
| `play` | Client ➔ Server | `{ roomId, time }` | Host/Moderator resumes playback; broadcasts to room. |
| `pause` | Client ➔ Server | `{ roomId, time }` | Host/Moderator pauses playback; broadcasts to room. |
| `seek` | Client ➔ Server | `{ roomId, time }` | Host/Moderator scrubs timeline; broadcasts to room. |
| `change_video`| Client ➔ Server | `{ roomId, videoId }` | Host/Moderator changes video; broadcasts to room. |
| `assign_role` | Client ➔ Server | `{ roomId, userId, role }` | Host promotes/demotes participant (`moderator` \| `participant`). |
| `remove_participant` | Client ➔ Server | `{ roomId, userId }` | Host removes participant from party. |
| `transfer_host` | Client ➔ Server | `{ roomId, userId }` | Host transfers leadership to another participant. |
| `user_joined` | Server ➔ Client | `{ username, userId, role, participants }` | Broadcast when someone joins. |
| `user_left` | Server ➔ Client | `{ username, userId, participants }` | Broadcast when someone leaves or disconnects. |
| `role_assigned` | Server ➔ Client | `{ userId, username, role, participants }` | Broadcast when a role is modified. |
| `participant_removed` | Server ➔ Client | `{ userId, kicked, participants }` | Broadcast / direct notification on kick. |
| `send_message` | Client ➔ Server | `{ roomId, message }` | Sends live chat message. |
| `new_message` | Server ➔ Client | `{ id, userId, username, role, message, timestamp }` | Broadcasts chat message. |
| `send_reaction` | Client ➔ Server | `{ roomId, emoji }` | Sends animated emoji reaction. |
| `new_reaction` | Server ➔ Client | `{ id, userId, username, emoji, timestamp }` | Broadcasts floating emoji reaction. |

---

## 🚀 Getting Started (Local Setup)

### Prerequisites
- Node.js (v18 or higher)
- npm (v9 or higher)

### 1. Backend Setup
```bash
cd backend
npm install
node server.js
```
The backend server starts on `http://localhost:3000`.

### 2. Frontend Setup
```bash
cd frontend
npm install
npm run dev
```
The frontend dev server starts on `http://localhost:5173`.

---

## 🧪 Testing Multi-Tab Synchronization

1. Open `http://localhost:5173` in **Tab 1**:
   - Enter your name (e.g. `Alice`) and click **"Create & Host Watch Party"**.
   - Notice you are given the 👑 **Host** badge and full controls.
2. Open `http://localhost:5173` in **Tab 2** (or in an Incognito window):
   - Enter name (e.g. `Bob`) and enter the room code created in Tab 1 (or use the copied Invite Link).
   - Notice Bob is given the 👤 **Participant** badge and player controls are locked.
3. Test **Play / Pause / Seek**:
   - Press Play or scrub the timeline in Tab 1. Watch Tab 2 follow seamlessly in real time!
4. Test **Promote to Moderator**:
   - In Tab 1, click the shield icon next to Bob to promote him to 🛡️ **Moderator**.
   - Tab 2 receives an instant toast notification and Bob's playback controls unlock!
5. Test **Live Chat & Reactions**:
   - Send chat messages and click reaction emojis (🔥, 🎉) — enjoy the floating animations on both screens.
6. Test **Kick Participant**:
   - In Tab 1, click the kick icon next to Bob. Tab 2 receives a notification and is redirected to the lobby.

---

## 🌐 Deployment Guide

### Deploying to Render / Railway (Recommended)
1. **Backend**:
   - Create a new **Web Service** pointing to the `backend/` directory.
   - Build command: `npm install`
   - Start command: `node server.js`
   - Environment variables: `PORT=3000`
2. **Frontend**:
   - Create a new **Static Site** on Render or Vercel pointing to `frontend/`.
   - Build command: `npm run build`
   - Output directory: `dist`
   - Environment variable: `VITE_SOCKET_URL=https://your-backend-service.onrender.com`

---

## 💡 Code Understanding & Interview Preparedness

1. **How does Socket.IO enable real-time sync?**
   - Socket.IO establishes a persistent bidirectional WebSocket connection between client and server. Instead of periodic polling, events like `play`, `pause`, and `seek` are pushed with sub-50ms latency.
2. **How does Late-Joiner sync prevent video drift?**
   - When a user joins midway through a video, the server computes the elapsed time since playback started (`currentTime + (Date.now() - lastUpdatedTime) / 1000`) and dispatches `sync_state` so the new user starts at the exact second as everyone else.
3. **How is Role-Based Security enforced?**
   - Rather than trusting the UI, the server inspects the socket's associated `Participant` model on every privileged event (`play`, `pause`, `seek`, `change_video`, `assign_role`, `remove_participant`). If the user does not possess `host` or `moderator` privileges, the action is rejected.
4. **How are echo loops prevented on the player?**
   - When receiving a remote sync event from WebSockets, the player temporarily sets an `isRemoteSyncRef` flag to suppress emitting reciprocal play/pause/seek events back to the server.
