const { rateLimitError } = require("./appErrors")

const WINDOW_MS = 60_000
const MAX_KEYS = 10_000
const PLAYBACK = new Set(["play", "pause", "seek", "change-video", "set-playback-rate", "get-playback-state", "playback-clock", "video-ended"])
const QUEUE = new Set(["add-queue-video", "remove-queue-video", "move-queue-video", "skip-video"])

function createRateLimiter(limit, { windowMs = WINDOW_MS, maxKeys = MAX_KEYS, now = () => performance.now() } = {}) {
  const buckets = new Map()
  let nextSweep = 0

  return function consume(key) {
    const time = now()
    if (time >= nextSweep) {
      for (const [id, bucket] of buckets) {
        if (bucket.until <= time) buckets.delete(id)
      }
      nextSweep = time + windowMs
    }

    let bucket = buckets.get(key)
    if (bucket?.until <= time) {
      buckets.delete(key)
      bucket = undefined
    }
    if (!bucket) {
      if (buckets.size >= maxKeys) return Math.max(1, Math.ceil(nextSweep - time))
      bucket = { count: 0, until: time + windowMs }
      buckets.set(key, bucket)
    }
    if (bucket.count >= limit) return Math.max(1, Math.ceil(bucket.until - time))
    bucket.count++
    return 0
  }
}

function createRateGuards(rates, limiter = limit => createRateLimiter(limit)) {
  const connection = limiter(rates.connection, "connection")
  const authenticate = limiter(rates.connection, "authenticate")
  const session = limiter(rates.session, "session")
  const create = limiter(rates.create, "create")
  const createIp = limiter(rates.createIp, "create-ip")
  const join = limiter(rates.join, "join")
  const joinIp = limiter(rates.joinIp, "join-ip")
  const playback = limiter(rates.playback, "playback")
  const queue = limiter(rates.queue, "queue")
  const queueRead = limiter(rates.queueRead, "queue-read")
  const events = limiter(rates.event, "event")

  async function socketEvent(event, guestId, ip) {
    const global = await events(guestId)
    let retry = global
    if (!retry) {
      if (event === "create-room") retry = await createIp(ip) || await create(guestId)
      else if (event === "join-room" || event === "resume-room") retry = await joinIp(ip) || await join(guestId)
      else if (event === "skip-video") retry = await queue(guestId) || await playback(guestId)
      else if (PLAYBACK.has(event)) retry = await playback(guestId)
      else if (QUEUE.has(event)) retry = await queue(guestId)
      else if (event === "get-queue-video-title") retry = await queueRead(guestId)
    }
    return retry ? rateLimitError(retry) : null
  }

  return { connection, authenticate, session, socketEvent }
}

module.exports = { createRateLimiter, createRateGuards }
