const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"])
const EMBED_HOSTS = new Set(["youtube-nocookie.com", "www.youtube-nocookie.com"])

export function isYouTubeVideoId(value) {
  return typeof value === "string" && VIDEO_ID.test(value)
}

export function parseYouTubeVideoId(input) {
  if (typeof input !== "string") return null
  const value = input.trim()
  if (isYouTubeVideoId(value)) return value
  if (!value) return null

  const address = value.startsWith("//")
    ? "https:" + value
    : value.includes("://") ? value : "https://" + value

  let url
  try {
    url = new URL(address)
  } catch {
    return null
  }

  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) {
    return null
  }

  const path = url.pathname.replace(/\/$/, "")
  let id

  if (url.hostname === "youtu.be") {
    id = path.slice(1)
  } else if (YOUTUBE_HOSTS.has(url.hostname)) {
    id = path === "/watch" ? url.searchParams.get("v") : path.match(/^\/(?:embed|shorts)\/([^/]+)$/)?.[1]
  } else if (EMBED_HOSTS.has(url.hostname)) {
    id = path.match(/^\/embed\/([^/]+)$/)?.[1]
  }

  return isYouTubeVideoId(id) ? id : null
}
