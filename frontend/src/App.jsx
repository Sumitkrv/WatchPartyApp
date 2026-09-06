import { useState, useEffect } from "react";
import { socket } from "./socket";
import RoomControls from "./components/RoomControls";
import VideoPlayer from "./components/VideoPlayer";
import Participants from "./components/Participants";
import ChatAndReactions from "./components/ChatAndReactions";
import {
  FaPlay,
  FaSignOutAlt,
  FaCrown,
  FaShieldAlt,
  FaUser,
  FaBell,
  FaWifi
} from "react-icons/fa";

function App() {
  const [roomId, setRoomId] = useState(null);
  const [username, setUsername] = useState("");
  const [role, setRole] = useState("participant");
  const [participants, setParticipants] = useState([]);
  const [toast, setToast] = useState(null);
  const [isConnected, setIsConnected] = useState(socket.connected);

  const showToast = (message, type = "info") => {
    setToast({ message, type });
    setTimeout(() => {
      setToast((curr) => (curr?.message === message ? null : curr));
    }, 4000);
  };

  useEffect(() => {
    const handleConnect = () => setIsConnected(true);
    const handleDisconnect = () => setIsConnected(false);

    socket.on("connect", handleConnect);
    socket.on("disconnect", handleDisconnect);

    // Global room event listeners
    const handleParticipantsUpdate = (users) => {
      setParticipants(users);
      const me = users.find((u) => u.id === socket.id);
      if (me && me.role !== role) {
        setRole(me.role);
        showToast(`Your role was updated to ${me.role.toUpperCase()}`, "info");
      }
    };

    const handleUserJoined = (data) => {
      if (data.userId !== socket.id) {
        showToast(`${data.username} joined the party! 🎉`, "success");
      }
      if (data.participants) {
        setParticipants(data.participants);
      }
    };

    const handleUserLeft = (data) => {
      showToast(`${data.username} left the room.`, "info");
      if (data.participants) {
        setParticipants(data.participants);
      }
    };

    const handleRoleAssigned = (data) => {
      if (data.participants) {
        setParticipants(data.participants);
      }
      const isMe = data.userId === socket.id;
      showToast(
        isMe
          ? `You have been promoted to ${data.role.toUpperCase()}!`
          : `${data.username} was assigned role: ${data.role.toUpperCase()}`,
        "info"
      );
    };

    const handleParticipantRemoved = (data) => {
      if (data.kicked || data.userId === socket.id) {
        alert("You have been removed from the room by the host.");
        setRoomId(null);
        setRole("participant");
        setParticipants([]);
        return;
      }
      if (data.username) {
        showToast(`${data.username} was removed by the host.`, "warning");
      }
      if (data.participants) {
        setParticipants(data.participants);
      }
    };

    const handleHostTransferred = (data) => {
      if (data.newHostId === socket.id) {
        showToast("👑 You are now the Host of this watch party!", "success");
        setRole("host");
      } else {
        showToast(`Host leadership transferred to ${data.newHostName || "a new participant"}.`, "info");
      }
      if (data.participants) {
        setParticipants(data.participants);
      }
    };

    const handleError = (data) => {
      showToast(data.message || "An error occurred.", "error");
    };

    socket.on("participants", handleParticipantsUpdate);
    socket.on("user_joined", handleUserJoined);
    socket.on("user_left", handleUserLeft);
    socket.on("role_assigned", handleRoleAssigned);
    socket.on("participant_removed", handleParticipantRemoved);
    socket.on("host_transferred", handleHostTransferred);
    socket.on("error_message", handleError);

    return () => {
      socket.off("connect", handleConnect);
      socket.off("disconnect", handleDisconnect);
      socket.off("participants", handleParticipantsUpdate);
      socket.off("user_joined", handleUserJoined);
      socket.off("user_left", handleUserLeft);
      socket.off("role_assigned", handleRoleAssigned);
      socket.off("participant_removed", handleParticipantRemoved);
      socket.off("host_transferred", handleHostTransferred);
      socket.off("error_message", handleError);
    };
  }, [role]);

  // Join or create room
  const handleJoinParty = ({ roomId: targetRoomId, username: name, isCreator }) => {
    setUsername(name);
    setRoomId(targetRoomId);

    socket.emit("join_room", {
      roomId: targetRoomId,
      username: name,
      isCreator
    });
  };

  const handleLeaveParty = () => {
    if (confirm("Leave this watch party?")) {
      socket.emit("leave_room", { roomId });
      setRoomId(null);
      setRole("participant");
      setParticipants([]);
      showToast("You left the watch party.", "info");
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 text-slate-100 flex flex-col">
      {/* Toast Notification Banner */}
      {toast && (
        <div className="fixed top-5 left-1/2 -translate-x-1/2 z-50 animate-bounce">
          <div
            className={`px-5 py-2.5 rounded-2xl shadow-2xl flex items-center gap-2 text-xs font-semibold backdrop-blur-md border ${
              toast.type === "error"
                ? "bg-rose-950/80 border-rose-500/50 text-rose-200"
                : toast.type === "warning"
                ? "bg-amber-950/80 border-amber-500/50 text-amber-200"
                : toast.type === "success"
                ? "bg-emerald-950/80 border-emerald-500/50 text-emerald-200"
                : "bg-indigo-950/80 border-indigo-500/50 text-indigo-200"
            }`}
          >
            <FaBell />
            <span>{toast.message}</span>
          </div>
        </div>
      )}

      {/* Top Navigation Bar */}
      <header className="border-b border-slate-800/80 bg-slate-900/50 backdrop-blur-md sticky top-0 z-40 px-6 py-3.5">
        <div className="max-w-7xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-600 to-purple-600 flex items-center justify-center text-white shadow-md shadow-indigo-600/30">
              <FaPlay className="text-xs ml-0.5" />
            </div>
            <div>
              <span className="font-extrabold text-base tracking-tight bg-gradient-to-r from-white to-slate-400 bg-clip-text text-transparent">
                YouTube Watch Party
              </span>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <span
                  className={`w-2 h-2 rounded-full ${
                    isConnected ? "bg-emerald-400 animate-pulse" : "bg-rose-500"
                  }`}
                />
                <span>{isConnected ? "Connected" : "Reconnecting..."}</span>
              </div>
            </div>
          </div>

          {roomId && (
            <div className="flex items-center gap-3">
              {/* Role Badge */}
              <div
                className={`flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-semibold border ${
                  role === "host"
                    ? "bg-amber-500/10 border-amber-500/30 text-amber-300"
                    : role === "moderator"
                    ? "bg-blue-500/10 border-blue-500/30 text-blue-300"
                    : "bg-slate-800 border-slate-700 text-slate-300"
                }`}
              >
                {role === "host" ? (
                  <FaCrown className="text-amber-400" />
                ) : role === "moderator" ? (
                  <FaShieldAlt className="text-blue-400" />
                ) : (
                  <FaUser className="text-slate-400" />
                )}
                <span className="capitalize">{role}</span>
              </div>

              {/* Leave Room Button */}
              <button
                type="button"
                onClick={handleLeaveParty}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-rose-950/60 hover:text-rose-300 hover:border-rose-500/40 border border-slate-700 text-slate-300 text-xs transition-all flex items-center gap-1.5"
              >
                <FaSignOutAlt />
                <span className="hidden sm:inline">Leave</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 p-4 md:p-6 flex items-center justify-center">
        {!roomId ? (
          <RoomControls onJoin={handleJoinParty} />
        ) : (
          <div className="w-full max-w-7xl grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Left Column: Synchronized Video Player & Controls */}
            <div className="lg:col-span-2">
              <VideoPlayer roomId={roomId} role={role} />
            </div>

            {/* Right Column: Participants and Live Chat */}
            <div className="flex flex-col gap-6">
              {/* Participants Card */}
              <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 shadow-2xl backdrop-blur-md">
                <Participants
                  roomId={roomId}
                  participants={participants}
                  currentUserRole={role}
                />
              </div>

              {/* Live Chat & Emoji Reactions Card */}
              <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-5 shadow-2xl backdrop-blur-md flex-1">
                <ChatAndReactions roomId={roomId} currentUserRole={role} />
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;