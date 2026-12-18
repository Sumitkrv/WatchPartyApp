const { createHash, randomBytes, randomUUID } = require("node:crypto")
const { DEFAULT_GUEST_SESSION_TTL_MS, DEFAULT_LIMITS } = require("./config")
const { isGuestToken } = require("./requestValidation")

function digest(token) {
  return createHash("sha256").update(token).digest("hex")
}

function createGuestSessions(ttlMs = DEFAULT_GUEST_SESSION_TTL_MS, capacity = DEFAULT_LIMITS.maxGuestSessions) {
  const sessions = new Map()
  const keysBySession = new WeakMap()
  let nextExpiry = Infinity

  function pruneExpired() {
    const now = Date.now()
    nextExpiry = Infinity
    for (const [key, session] of sessions) {
      if (session.expiresAt <= now) sessions.delete(key)
      else nextExpiry = Math.min(nextExpiry, session.expiresAt)
    }
  }

  function issue() {
    const now = Date.now()
    if (sessions.size >= capacity && now >= nextExpiry) pruneExpired()
    if (sessions.size >= capacity) return null
    const token = randomBytes(32).toString("base64url")
    const session = { userId: randomUUID(), expiresAt: now + ttlMs }
    const key = digest(token)
    sessions.set(key, session)
    nextExpiry = Math.min(nextExpiry, session.expiresAt)
    keysBySession.set(session, key)
    return { ...session, token }
  }

  function authenticate(token) {
    if (!isGuestToken(token)) return null
    const key = digest(token)
    const session = sessions.get(key)
    if (!session) return null
    if (session.expiresAt <= Date.now()) {
      sessions.delete(key)
      return null
    }
    return session
  }

  function isActive(session) {
    return session.expiresAt > Date.now() && sessions.get(keysBySession.get(session)) === session
  }

  function revoke(session) {
    sessions.delete(keysBySession.get(session))
    keysBySession.delete(session)
  }

  return { issue, authenticate, isActive, pruneExpired, revoke }
}

module.exports = { createGuestSessions }
