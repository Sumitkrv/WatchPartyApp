import { useState } from "react";
import { socket } from "../socket";
import {
  FaCrown,
  FaShieldAlt,
  FaUser,
  FaUserMinus,
  FaExchangeAlt,
  FaCopy,
  FaCheck,
  FaShareAlt
} from "react-icons/fa";

function Participants({ roomId, participants, currentUserRole, onKicked }) {
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const isHost = currentUserRole === "host";

  const copyRoomCode = () => {
    navigator.clipboard.writeText(roomId);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  const copyInviteLink = () => {
    const inviteUrl = `${window.location.origin}${window.location.pathname}?room=${roomId}`;
    navigator.clipboard.writeText(inviteUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handlePromoteOrDemote = (user) => {
    if (!isHost) return;
    const newRole = user.role === "moderator" ? "participant" : "moderator";
    socket.emit("assign_role", {
      roomId,
      userId: user.id,
      role: newRole
    });
  };

  const handleRemove = (user) => {
    if (!isHost) return;
    if (confirm(`Remove "${user.name || user.username}" from the watch party?`)) {
      socket.emit("remove_participant", {
        roomId,
        userId: user.id
      });
    }
  };

  const handleTransferHost = (user) => {
    if (!isHost) return;
    if (
      confirm(
        `Transfer Host control to "${user.name || user.username}"? You will become a Moderator.`
      )
    ) {
      socket.emit("transfer_host", {
        roomId,
        userId: user.id
      });
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Room Header & Invite Share */}
      <div className="mb-4 pb-3 border-b border-slate-700/60">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs uppercase tracking-wider text-slate-400 font-semibold">
            Watch Room
          </span>
          <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 text-[11px] font-medium border border-indigo-500/30">
            {participants.length} {participants.length === 1 ? "person" : "people"}
          </span>
        </div>

        <div className="flex items-center justify-between bg-slate-800/90 rounded-xl px-3 py-2 border border-slate-700/50 mb-2">
          <span className="font-mono font-bold text-sm tracking-wider text-indigo-200">
            {roomId}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={copyRoomCode}
              title="Copy room code"
              className="p-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-300 hover:text-white transition-all text-xs flex items-center gap-1"
            >
              {copiedCode ? <FaCheck className="text-emerald-400" /> : <FaCopy />}
              <span className="text-[10px]">{copiedCode ? "Copied" : "Code"}</span>
            </button>
            <button
              type="button"
              onClick={copyInviteLink}
              title="Copy direct shareable link"
              className="p-1.5 rounded-lg bg-indigo-600/80 hover:bg-indigo-600 text-white transition-all text-xs flex items-center gap-1"
            >
              {copiedLink ? <FaCheck className="text-emerald-300" /> : <FaShareAlt />}
              <span className="text-[10px]">{copiedLink ? "Copied Link" : "Invite Link"}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Participants List */}
      <div className="flex-1 overflow-y-auto space-y-2 pr-1 max-h-[340px]">
        {participants.map((user) => {
          const isMe = user.id === socket.id;
          const userRole = user.role;

          return (
            <div
              key={user.id}
              className={`p-2.5 rounded-xl border transition-all flex items-center justify-between gap-2 ${
                isMe
                  ? "bg-indigo-950/40 border-indigo-500/40 shadow-sm"
                  : "bg-slate-800/60 border-slate-700/50 hover:bg-slate-800/90"
              }`}
            >
              {/* User Info */}
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
                    userRole === "host"
                      ? "bg-amber-500/20 text-amber-300 border border-amber-500/30"
                      : userRole === "moderator"
                      ? "bg-blue-500/20 text-blue-300 border border-blue-500/30"
                      : "bg-slate-700/60 text-slate-300 border border-slate-600/30"
                  }`}
                >
                  {userRole === "host" ? (
                    <FaCrown className="text-amber-400" />
                  ) : userRole === "moderator" ? (
                    <FaShieldAlt className="text-blue-400" />
                  ) : (
                    <FaUser className="text-slate-400" />
                  )}
                </div>

                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-white truncate">
                      {user.name || user.username}
                    </span>
                    {isMe && (
                      <span className="text-[10px] text-indigo-400 font-bold bg-indigo-500/10 px-1 rounded">
                        You
                      </span>
                    )}
                  </div>
                  <span
                    className={`text-[10px] capitalize font-medium ${
                      userRole === "host"
                        ? "text-amber-300"
                        : userRole === "moderator"
                        ? "text-blue-300"
                        : "text-slate-400"
                    }`}
                  >
                    {userRole}
                  </span>
                </div>
              </div>

              {/* Host Actions for other participants */}
              {isHost && !isMe && (
                <div className="flex items-center gap-1 shrink-0">
                  {/* Promote / Demote */}
                  <button
                    type="button"
                    onClick={() => handlePromoteOrDemote(user)}
                    title={
                      userRole === "moderator"
                        ? "Demote to Participant"
                        : "Promote to Moderator"
                    }
                    className={`p-1.5 rounded-lg text-xs transition-colors border ${
                      userRole === "moderator"
                        ? "bg-blue-500/20 text-blue-300 border-blue-500/30 hover:bg-blue-500/40"
                        : "bg-slate-700 text-slate-300 border-slate-600 hover:text-blue-300 hover:bg-slate-600"
                    }`}
                  >
                    <FaShieldAlt />
                  </button>

                  {/* Transfer Host */}
                  <button
                    type="button"
                    onClick={() => handleTransferHost(user)}
                    title="Make Host (Transfer leadership)"
                    className="p-1.5 rounded-lg bg-slate-700 text-slate-300 border border-slate-600 hover:text-amber-300 hover:bg-slate-600 text-xs transition-colors"
                  >
                    <FaExchangeAlt />
                  </button>

                  {/* Kick / Remove */}
                  <button
                    type="button"
                    onClick={() => handleRemove(user)}
                    title="Remove user from party"
                    className="p-1.5 rounded-lg bg-rose-500/20 text-rose-300 border border-rose-500/30 hover:bg-rose-500/40 text-xs transition-colors"
                  >
                    <FaUserMinus />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default Participants;