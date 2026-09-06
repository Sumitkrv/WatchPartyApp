import { useState, useEffect } from "react";
import { FaPlay, FaUsers, FaCrown, FaRandom, FaCompass } from "react-icons/fa";

function RoomControls({ onJoin }) {
  const [activeTab, setActiveTab] = useState("create"); // 'create' | 'join'
  const [username, setUsername] = useState("");
  const [roomId, setRoomId] = useState("");
  const [error, setError] = useState("");

  // Helper to generate random 6-character room codes
  const generateRandomCode = () => {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "WATCH-";
    for (let i = 0; i < 4; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return code;
  };

  useEffect(() => {
    // Restore username from localStorage if available
    const savedName = localStorage.getItem("watchparty_username");
    if (savedName) setUsername(savedName);

    // Check for room param in URL query string (?room=CODE)
    const urlParams = new URLSearchParams(window.location.search);
    const roomParam = urlParams.get("room");
    if (roomParam) {
      setRoomId(roomParam.toUpperCase());
      setActiveTab("join");
    } else {
      setRoomId(generateRandomCode());
    }
  }, []);

  const handleCreate = (e) => {
    e.preventDefault();
    if (!username.trim()) {
      setError("Please enter your display name.");
      return;
    }
    if (!roomId.trim()) {
      setError("Please specify a room code.");
      return;
    }

    const cleanName = username.trim();
    const cleanRoom = roomId.trim().toUpperCase();
    localStorage.setItem("watchparty_username", cleanName);
    setError("");
    onJoin({ roomId: cleanRoom, username: cleanName, isCreator: true });
  };

  const handleJoin = (e) => {
    e.preventDefault();
    if (!username.trim()) {
      setError("Please enter your display name.");
      return;
    }
    if (!roomId.trim()) {
      setError("Please enter the room code to join.");
      return;
    }

    const cleanName = username.trim();
    const cleanRoom = roomId.trim().toUpperCase();
    localStorage.setItem("watchparty_username", cleanName);
    setError("");
    onJoin({ roomId: cleanRoom, username: cleanName, isCreator: false });
  };

  return (
    <div className="max-w-xl mx-auto w-full bg-slate-900/80 backdrop-blur-xl border border-slate-700/60 rounded-3xl p-8 shadow-2xl relative overflow-hidden">
      {/* Glow decorative accents */}
      <div className="absolute -top-24 -right-24 w-48 h-48 bg-indigo-500/20 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-24 -left-24 w-48 h-48 bg-purple-500/20 rounded-full blur-3xl pointer-events-none" />

      <div className="text-center mb-8 relative z-10">
        <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-tr from-indigo-600 to-purple-600 shadow-lg shadow-indigo-500/30 text-white text-2xl mb-4 animate-pulse">
          <FaPlay className="ml-1" />
        </div>
        <h1 className="text-3xl font-extrabold text-white tracking-tight">
          YouTube Watch Party
        </h1>
        <p className="text-slate-400 text-sm mt-2 max-w-sm mx-auto">
          Synchronize YouTube playback, scrub in real-time, chat with friends, and manage party roles.
        </p>
      </div>

      {/* Tabs */}
      <div className="flex bg-slate-800/80 p-1 rounded-2xl mb-6 relative z-10 border border-slate-700/50">
        <button
          type="button"
          onClick={() => {
            setActiveTab("create");
            if (!roomId || !roomId.startsWith("WATCH-")) {
              setRoomId(generateRandomCode());
            }
            setError("");
          }}
          className={`flex-1 py-2.5 px-4 rounded-xl text-sm font-semibold transition-all flex items-center justify-center gap-2 ${
            activeTab === "create"
              ? "bg-gradient-to-r from-indigo-600 to-purple-600 text-white shadow-md shadow-indigo-600/30"
              : "text-slate-400 hover:text-white"
          }`}
        >
          <FaCrown className="text-xs" />
          Create Room
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveTab("join");
            setError("");
          }}
          className={`flex-1 py-2.5 px-4 rounded-xl text-sm font-semibold transition-all flex items-center justify-center gap-2 ${
            activeTab === "join"
              ? "bg-gradient-to-r from-indigo-600 to-purple-600 text-white shadow-md shadow-indigo-600/30"
              : "text-slate-400 hover:text-white"
          }`}
        >
          <FaUsers className="text-xs" />
          Join Room
        </button>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="mb-5 bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs px-4 py-2.5 rounded-xl text-center">
          {error}
        </div>
      )}

      {/* Form */}
      <form onSubmit={activeTab === "create" ? handleCreate : handleJoin} className="space-y-4 relative z-10">
        <div>
          <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2">
            Your Name
          </label>
          <input
            type="text"
            placeholder="e.g. Alex, Sam, Taylor"
            maxLength={25}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="w-full bg-slate-800/90 border border-slate-700 rounded-xl px-4 py-3 text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-all text-sm"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2">
            {activeTab === "create" ? "Room Code (Auto-generated or custom)" : "Room Code to Join"}
          </label>
          <div className="relative flex items-center">
            <input
              type="text"
              placeholder="e.g. WATCH-9X2Y"
              maxLength={20}
              value={roomId}
              onChange={(e) => setRoomId(e.target.value.toUpperCase())}
              className="w-full bg-slate-800/90 border border-slate-700 rounded-xl px-4 py-3 text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-all font-mono text-sm tracking-wider uppercase pr-12"
            />
            {activeTab === "create" && (
              <button
                type="button"
                onClick={() => setRoomId(generateRandomCode())}
                title="Generate new random room code"
                className="absolute right-3 text-slate-400 hover:text-indigo-400 p-1.5 transition-colors"
              >
                <FaRandom />
              </button>
            )}
          </div>
        </div>

        <button
          type="submit"
          className="w-full mt-2 py-3.5 px-6 rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-500 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white font-semibold text-sm shadow-lg shadow-indigo-600/30 transition-all active:scale-[0.99] flex items-center justify-center gap-2"
        >
          {activeTab === "create" ? (
            <>
              <FaCrown className="text-amber-300" />
              Create & Host Watch Party
            </>
          ) : (
            <>
              <FaCompass />
              Join Party as Participant
            </>
          )}
        </button>
      </form>

      {/* Feature Badges */}
      <div className="mt-8 pt-6 border-t border-slate-800/80 grid grid-cols-3 gap-2 text-center text-[11px] text-slate-400">
        <div className="p-2 rounded-lg bg-slate-800/40">
          <span className="block text-amber-400 font-bold mb-0.5">👑 Roles</span>
          Host & Mod controls
        </div>
        <div className="p-2 rounded-lg bg-slate-800/40">
          <span className="block text-indigo-400 font-bold mb-0.5">⚡ Sync</span>
          Scrub & Playback
        </div>
        <div className="p-2 rounded-lg bg-slate-800/40">
          <span className="block text-purple-400 font-bold mb-0.5">💬 Chat</span>
          Live text & reactions
        </div>
      </div>
    </div>
  );
}

export default RoomControls;