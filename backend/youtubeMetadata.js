const { isYouTubeVideoId } = require("./requestValidation")
const MAX_CACHE_ENTRIES = 200
const MAX_IN_FLIGHT = 8
const TITLE_TTL = 10 * 60_000
const MISSING_TTL = 30_000

function createYouTubeTitleLookup(fetchMetadata = fetch, now = Date.now) {
  const cache = new Map()
  const pending = new Map()

  async function fetchTitle(videoId) {
    const url = new URL("https://www.youtube.com/oembed")
    url.searchParams.set("url", "https://www.youtube.com/watch?v=" + videoId)
    url.searchParams.set("format", "json")
    try {
      const response = await fetchMetadata(url, { redirect: "error", signal: AbortSignal.timeout(3000) })
      if (!response.ok) return null
      const { title } = await response.json()
      return typeof title === "string" && title.trim() ? title.trim().slice(0, 300) : null
    } catch {
      return null
    }
  }

  return async function lookupTitle(videoId) {
    if (!isYouTubeVideoId(videoId)) return null
    const cached = cache.get(videoId)
    if (cached?.expiresAt > now()) return cached.title
    if (pending.has(videoId)) return pending.get(videoId)
    if (pending.size >= MAX_IN_FLIGHT) return null

    const request = fetchTitle(videoId).then(title => {
      pending.delete(videoId)
      cache.delete(videoId)
      cache.set(videoId, { title, expiresAt: now() + (title ? TITLE_TTL : MISSING_TTL) })
      if (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value)
      return title
    })
    pending.set(videoId, request)
    return request
  }
}

module.exports = { createYouTubeTitleLookup }
