import { useEffect, useRef, useState, useCallback } from "react";
import { socket } from "../socket";
import {
  FaPlay,
  FaPause,
  FaRedoAlt,
  FaStepBackward,
  FaStepForward,
  FaLink,
  FaLock,
  FaSyncAlt,
  FaYoutube
} from "react-icons/fa";

// Sample videos for fast testing without needing to find YouTube links
const PRESET_VIDEOS = [
  { name: "Lofi Beats 🎵", id: "jfKfPfyJRdk" },
  { name: "Rick Astley 🕺", id: "dQw4w9WgXcQ" },
  { name: "Nature 4K 🌿", id: "ysz5S6PUM-U" },
  { name: "Elephants Dream 🎬", id: "07d2dXHYb94" }
];

function formatTime(seconds) {
  if (isNaN(seconds) || seconds < 0) return "00:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins < 10 ? "0" : ""}${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

function extractYouTubeId(input) {
  if (!input) return null;
  const trimmed = input.trim();

  // If already 11-char ID
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  // youtube.com/watch?v=XXXX
  const watchMatch = trimmed.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
  if (watchMatch) return watchMatch[1];

  // youtu.be/XXXX
  const shortMatch = trimmed.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
  if (shortMatch) return shortMatch[1];

  // youtube.com/embed/XXXX or /shorts/XXXX
  const embedMatch = trimmed.match(/(?:embed|shorts)\/([a-zA-Z0-9_-]{11})/);
  if (embedMatch) return embedMatch[1];

  return null;
}

function VideoPlayer({ roomId, role }) {
  const playerRef = useRef(null);
  const isPlayerReadyRef = useRef(false);
  const isRemoteSyncRef = useRef(false);

  const [currentVideoId, setCurrentVideoId] = useState("dQw4w9WgXcQ");
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [videoUrlInput, setVideoUrlInput] = useState("");
  const [inputError, setInputError] = useState("");
  const [syncStatus, setSyncStatus] = useState("In Sync");

  const canControl = role === "host" || role === "moderator";

  // Periodic progress tracker
  useEffect(() => {
    const timer = setInterval(() => {
      if (playerRef.current && isPlayerReadyRef.current) {
        try {
          const curr = playerRef.current.getCurrentTime() || 0;
          const dur = playerRef.current.getDuration() || 0;
          setCurrentTime(curr);
          if (dur > 0 && dur !== duration) setDuration(dur);
        } catch {
          // Player might not be ready or active
        }
      }
    }, 500);

    return () => clearInterval(timer);
  }, [duration]);

  // Synchronize state helper
  const applySyncState = useCallback((state) => {
    if (!state || !playerRef.current || !isPlayerReadyRef.current) return;

    isRemoteSyncRef.current = true;
    const { videoId, playState, currentTime: targetTime } = state;

    if (videoId && videoId !== currentVideoId) {
      setCurrentVideoId(videoId);
      playerRef.current.loadVideoById(videoId, targetTime || 0);
    } else if (typeof targetTime === "number") {
      const current = playerRef.current.getCurrentTime() || 0;
      // Seek if difference is greater than 1.5 seconds to prevent jitter
      if (Math.abs(current - targetTime) > 1.5) {
        playerRef.current.seekTo(targetTime, true);
        setCurrentTime(targetTime);
      }
    }

    if (playState === "playing") {
      playerRef.current.playVideo();
      setIsPlaying(true);
    } else {
      playerRef.current.pauseVideo();
      setIsPlaying(false);
    }

    setSyncStatus("Synced");
    setTimeout(() => {
      isRemoteSyncRef.current = false;
    }, 600);
  }, [currentVideoId]);

  // Load YouTube IFrame API & attach socket listeners
  useEffect(() => {
    let isMounted = true;

    const initPlayer = () => {
      if (playerRef.current) return;

      playerRef.current = new window.YT.Player("party-yt-player", {
        height: "100%",
        width: "100%",
        videoId: currentVideoId,
        playerVars: {
          autoplay: 0,
          controls: 1,
          rel: 0,
          modestbranding: 1,
          playsinline: 1
        },
        events: {
          onReady: (event) => {
            if (!isMounted) return;
            isPlayerReadyRef.current = true;
            setDuration(event.target.getDuration() || 0);
            // Request room state once player is ready
            socket.emit("sync_state", { roomId });
          },
          onStateChange: (event) => {
            if (!isMounted) return;
            // Ignore events caused by remote socket sync
            if (isRemoteSyncRef.current) return;

            // Optional: If Host/Mod triggers play/pause directly inside YouTube iframe
            if (canControl) {
              const time = event.target.getCurrentTime() || 0;
              if (event.data === window.YT.PlayerState.PLAYING) {
                setIsPlaying(true);
                socket.emit("play", { roomId, time });
              } else if (event.data === window.YT.PlayerState.PAUSED) {
                setIsPlaying(false);
                socket.emit("pause", { roomId, time });
              }
            }
          }
        }
      });
    };

    if (!window.YT || !window.YT.Player) {
      const existingScript = document.getElementById("yt-iframe-api-script");
      if (!existingScript) {
        const tag = document.createElement("script");
        tag.id = "yt-iframe-api-script";
        tag.src = "https://www.youtube.com/iframe_api";
        document.body.appendChild(tag);
      }
      window.onYouTubeIframeAPIReady = () => {
        initPlayer();
      };
    } else {
      initPlayer();
    }

    // Socket Event Listeners
    const handleSyncState = (state) => {
      applySyncState(state);
    };

    const handlePlay = (data) => {
      if (!playerRef.current || !isPlayerReadyRef.current) return;
      isRemoteSyncRef.current = true;
      if (data && typeof data.time === "number") {
        const current = playerRef.current.getCurrentTime() || 0;
        if (Math.abs(current - data.time) > 1.5) {
          playerRef.current.seekTo(data.time, true);
        }
      }
      playerRef.current.playVideo();
      setIsPlaying(true);
      setTimeout(() => {
        isRemoteSyncRef.current = false;
      }, 500);
    };

    const handlePause = (data) => {
      if (!playerRef.current || !isPlayerReadyRef.current) return;
      isRemoteSyncRef.current = true;
      if (data && typeof data.time === "number") {
        playerRef.current.seekTo(data.time, true);
      }
      playerRef.current.pauseVideo();
      setIsPlaying(false);
      setTimeout(() => {
        isRemoteSyncRef.current = false;
      }, 500);
    };

    const handleSeek = (data) => {
      if (!playerRef.current || !isPlayerReadyRef.current) return;
      if (typeof data.time === "number") {
        isRemoteSyncRef.current = true;
        playerRef.current.seekTo(data.time, true);
        setCurrentTime(data.time);
        setTimeout(() => {
          isRemoteSyncRef.current = false;
        }, 500);
      }
    };

    const handleChangeVideo = (data) => {
      if (!playerRef.current || !isPlayerReadyRef.current) return;
      if (data.videoId) {
        isRemoteSyncRef.current = true;
        setCurrentVideoId(data.videoId);
        playerRef.current.loadVideoById(data.videoId, 0);
        setCurrentTime(0);
        setIsPlaying(true);
        setTimeout(() => {
          isRemoteSyncRef.current = false;
        }, 500);
      }
    };

    socket.on("sync_state", handleSyncState);
    socket.on("play", handlePlay);
    socket.on("pause", handlePause);
    socket.on("seek", handleSeek);
    socket.on("change_video", handleChangeVideo);
    socket.on("change-video", handleChangeVideo);

    return () => {
      isMounted = false;
      socket.off("sync_state", handleSyncState);
      socket.off("play", handlePlay);
      socket.off("pause", handlePause);
      socket.off("seek", handleSeek);
      socket.off("change_video", handleChangeVideo);
      socket.off("change-video", handleChangeVideo);
    };
  }, [roomId, canControl, applySyncState]);

  // Host/Mod control actions
  const togglePlay = () => {
    if (!canControl || !playerRef.current) return;
    const time = playerRef.current.getCurrentTime() || 0;

    if (isPlaying) {
      playerRef.current.pauseVideo();
      setIsPlaying(false);
      socket.emit("pause", { roomId, time });
    } else {
      playerRef.current.playVideo();
      setIsPlaying(true);
      socket.emit("play", { roomId, time });
    }
  };

  const handleSeekChange = (e) => {
    if (!canControl || !playerRef.current) return;
    const targetTime = parseFloat(e.target.value);
    setCurrentTime(targetTime);
    playerRef.current.seekTo(targetTime, true);
    socket.emit("seek", { roomId, time: targetTime });
  };

  const handleJump = (deltaSeconds) => {
    if (!canControl || !playerRef.current) return;
    const current = playerRef.current.getCurrentTime() || 0;
    const target = Math.max(0, Math.min(duration, current + deltaSeconds));
    setCurrentTime(target);
    playerRef.current.seekTo(target, true);
    socket.emit("seek", { roomId, time: target });
  };

  const triggerChangeVideo = (targetId) => {
    if (!canControl) return;
    const videoId = extractYouTubeId(targetId);
    if (!videoId) {
      setInputError("Invalid YouTube URL or ID.");
      return;
    }

    setInputError("");
    setVideoUrlInput("");
    socket.emit("change_video", { roomId, videoId });
  };

  const requestSync = () => {
    setSyncStatus("Syncing...");
    socket.emit("sync_state", { roomId });
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Video Screen Container */}
      <div className="relative w-full aspect-video bg-black rounded-2xl overflow-hidden shadow-2xl border border-slate-800">
        <div id="party-yt-player" className="w-full h-full pointer-events-auto" />
      </div>

      {/* Synchronized Playback Control Deck */}
      <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-4 shadow-xl backdrop-blur-md">
        {/* Scrubber & Timestamp row */}
        <div className="flex items-center gap-3 mb-3">
          <span className="text-xs font-mono text-slate-400 w-12 text-right">
            {formatTime(currentTime)}
          </span>
          <div className="flex-1 relative flex items-center">
            <input
              type="range"
              min={0}
              max={duration || 100}
              step={0.5}
              value={currentTime}
              disabled={!canControl}
              onChange={handleSeekChange}
              className={`w-full h-2 rounded-lg appearance-none cursor-pointer bg-slate-700 transition-all ${
                canControl ? "hover:bg-slate-600" : "opacity-60 cursor-not-allowed"
              }`}
            />
          </div>
          <span className="text-xs font-mono text-slate-400 w-12">
            {formatTime(duration)}
          </span>
        </div>

        {/* Buttons and Sync Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Play / Skip Controls */}
          <div className="flex items-center gap-2">
            {canControl ? (
              <>
                <button
                  type="button"
                  onClick={() => handleJump(-10)}
                  title="Rewind 10 seconds"
                  className="p-2.5 rounded-xl bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700 active:scale-95 transition-all text-sm"
                >
                  <FaStepBackward />
                </button>
                <button
                  type="button"
                  onClick={togglePlay}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white font-semibold flex items-center gap-2 shadow-lg shadow-indigo-600/25 active:scale-95 transition-all text-sm"
                >
                  {isPlaying ? (
                    <>
                      <FaPause className="text-xs" /> Pause
                    </>
                  ) : (
                    <>
                      <FaPlay className="text-xs ml-0.5" /> Play
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => handleJump(10)}
                  title="Forward 10 seconds"
                  className="p-2.5 rounded-xl bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700 active:scale-95 transition-all text-sm"
                >
                  <FaStepForward />
                </button>
              </>
            ) : (
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-800/80 border border-slate-700/60 text-xs text-slate-300">
                <FaLock className="text-amber-400" />
                <span>Viewing Mode (Controls locked to Host & Mod)</span>
              </div>
            )}
          </div>

          {/* Sync status & Manual Sync Button */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={requestSync}
              title="Click if your video is out of sync with the host"
              className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-indigo-300 hover:text-white border border-indigo-500/20 transition-all"
            >
              <FaSyncAlt className="text-[10px]" />
              Sync with Host
            </button>
          </div>
        </div>
      </div>

      {/* Change Video Section (Host and Moderator only) */}
      {canControl && (
        <div className="bg-slate-900/90 border border-slate-800/80 rounded-2xl p-4 shadow-xl">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <FaYoutube className="text-red-500 text-base" /> Change Video (Host / Mod)
            </h3>
            {inputError && <span className="text-xs text-rose-400">{inputError}</span>}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              triggerChangeVideo(videoUrlInput);
            }}
            className="flex gap-2 mb-3"
          >
            <div className="relative flex-1">
              <FaLink className="absolute left-3.5 top-3.5 text-slate-500 text-xs" />
              <input
                type="text"
                placeholder="Paste YouTube link (e.g. https://youtu.be/... or watch?v=...)"
                value={videoUrlInput}
                onChange={(e) => setVideoUrlInput(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded-xl pl-9 pr-4 py-2.5 text-white placeholder-slate-500 text-xs focus:outline-none focus:border-indigo-500"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition-all flex items-center gap-1.5 shadow-md shadow-indigo-600/20"
            >
              <FaRedoAlt className="text-[10px]" /> Load Video
            </button>
          </form>

          {/* Quick presets */}
          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-800/60 text-xs">
            <span className="text-slate-400 text-[11px]">Quick Picks:</span>
            {PRESET_VIDEOS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => triggerChangeVideo(item.id)}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-[11px] transition-colors border border-slate-700/50"
              >
                {item.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default VideoPlayer;