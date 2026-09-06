import { useState, useEffect, useRef } from "react";
import { socket } from "../socket";
import { FaPaperPlane, FaComments, FaSmile } from "react-icons/fa";

const EMOJI_REACTIONS = ["❤️", "🔥", "😂", "👏", "🍿", "🎉"];

function ChatAndReactions({ roomId, currentUserRole }) {
  const [messages, setMessages] = useState([]);
  const [inputMessage, setInputMessage] = useState("");
  const [floatingEmojis, setFloatingEmojis] = useState([]);
  const chatBottomRef = useRef(null);

  // Auto-scroll chat to latest message
  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    const handleNewMessage = (msg) => {
      setMessages((prev) => [...prev, msg]);
    };

    const handleNewReaction = (reaction) => {
      const id = `${Date.now()}-${Math.random()}`;
      // Randomize horizontal float position (15% to 85%)
      const leftPos = Math.floor(Math.random() * 70) + 15;

      const newReaction = {
        id,
        emoji: reaction.emoji,
        username: reaction.username,
        left: leftPos
      };

      setFloatingEmojis((prev) => [...prev, newReaction]);

      // Remove after animation completes
      setTimeout(() => {
        setFloatingEmojis((prev) => prev.filter((r) => r.id !== id));
      }, 2300);
    };

    socket.on("new_message", handleNewMessage);
    socket.on("new_reaction", handleNewReaction);

    return () => {
      socket.off("new_message", handleNewMessage);
      socket.off("new_reaction", handleNewReaction);
    };
  }, []);

  const handleSendMessage = (e) => {
    e.preventDefault();
    const trimmed = inputMessage.trim();
    if (!trimmed) return;

    socket.emit("send_message", {
      roomId,
      message: trimmed
    });

    setInputMessage("");
  };

  const handleSendReaction = (emoji) => {
    socket.emit("send_reaction", {
      roomId,
      emoji
    });
  };

  return (
    <div className="flex flex-col h-full relative">
      {/* Floating Emoji Reaction Canvas (positioned over container) */}
      <div className="pointer-events-none fixed inset-0 z-50 overflow-hidden">
        {floatingEmojis.map((item) => (
          <div
            key={item.id}
            style={{ left: `${item.left}%`, bottom: "120px" }}
            className="absolute animate-float-reaction flex flex-col items-center pointer-events-none select-none"
          >
            <span className="text-3xl filter drop-shadow-md">{item.emoji}</span>
            <span className="text-[10px] font-bold text-white bg-black/60 px-1.5 py-0.5 rounded-full mt-0.5 whitespace-nowrap">
              {item.username}
            </span>
          </div>
        ))}
      </div>

      {/* Header */}
      <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-700/60">
        <h3 className="text-xs uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1.5">
          <FaComments className="text-indigo-400" /> Room Chat
        </h3>
        <span className="text-[10px] text-slate-500">Live chat & reactions</span>
      </div>

      {/* Emoji Reaction Bar */}
      <div className="flex items-center justify-around bg-slate-800/80 border border-slate-700/50 rounded-xl p-1.5 mb-2 shadow-inner">
        <span className="text-[10px] text-slate-400 font-semibold pl-1 flex items-center gap-1">
          <FaSmile className="text-amber-400" /> React:
        </span>
        {EMOJI_REACTIONS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => handleSendReaction(emoji)}
            title={`React with ${emoji}`}
            className="text-lg hover:scale-125 active:scale-95 transition-transform p-1 rounded hover:bg-slate-700/60"
          >
            {emoji}
          </button>
        ))}
      </div>

      {/* Message History */}
      <div className="flex-1 overflow-y-auto space-y-2 pr-1 min-h-[160px] max-h-[220px]">
        {messages.length === 0 ? (
          <div className="text-center text-slate-500 text-xs py-6">
            Say hi to everyone in the party! 👋
          </div>
        ) : (
          messages.map((msg) => {
            const isMe = msg.userId === socket.id;
            return (
              <div
                key={msg.id}
                className={`p-2 rounded-xl text-xs max-w-[90%] break-words ${
                  isMe
                    ? "ml-auto bg-indigo-600/30 border border-indigo-500/30 text-white"
                    : "bg-slate-800/80 border border-slate-700/60 text-slate-200"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-1">
                    <span className="font-bold text-[11px] text-indigo-300">
                      {msg.username}
                    </span>
                    {msg.role && (
                      <span
                        className={`text-[9px] px-1 rounded uppercase font-semibold ${
                          msg.role === "host"
                            ? "bg-amber-500/20 text-amber-300"
                            : msg.role === "moderator"
                            ? "bg-blue-500/20 text-blue-300"
                            : "bg-slate-700 text-slate-400"
                        }`}
                      >
                        {msg.role}
                      </span>
                    )}
                  </div>
                  <span className="text-[9px] text-slate-400">{msg.timestamp}</span>
                </div>
                <p className="leading-snug">{msg.message}</p>
              </div>
            );
          })
        )}
        <div ref={chatBottomRef} />
      </div>

      {/* Message Input Box */}
      <form onSubmit={handleSendMessage} className="mt-2 flex gap-1.5 pt-2 border-t border-slate-700/60">
        <input
          type="text"
          placeholder="Type a message..."
          value={inputMessage}
          maxLength={200}
          onChange={(e) => setInputMessage(e.target.value)}
          className="flex-1 bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
        />
        <button
          type="submit"
          className="p-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs transition-colors shadow-md shadow-indigo-600/30"
        >
          <FaPaperPlane />
        </button>
      </form>
    </div>
  );
}

export default ChatAndReactions;
