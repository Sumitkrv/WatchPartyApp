import { io } from "socket.io-client";

const socketUrl = import.meta.env.VITE_SOCKET_URL || (
  import.meta.env.DEV
    ? "http://localhost:3000"
    : "https://watch-party-app-1-n2qm.onrender.com"
);

export const socket = io(socketUrl, {
  autoConnect: true,
  reconnection: true,
  reconnectionAttempts: 10,
  reconnectionDelay: 1000,
  transports: ["websocket", "polling"]
});