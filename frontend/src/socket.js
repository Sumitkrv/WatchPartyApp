import { io } from "socket.io-client"

const backendUrl = resolveBackendUrl(import.meta.env.VITE_SOCKET_URL)
const storageKey = "watch-party:guest:" + backendUrl.origin
let guest = readGuest()
let pendingGuest
let retriedCredential = false

function resolveBackendUrl(value) {
  const fallback = new URL(window.location.origin)
  try {
    const url = new URL(value || fallback.href, fallback)
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return fallback
    if (fallback.protocol === "https:" && url.protocol !== "https:") return fallback
    return url
  } catch {
    return fallback
  }
}

function validGuest(session) {
  return typeof session?.token === "string" && /^[A-Za-z0-9_-]{43}$/.test(session.token) &&
    Number.isSafeInteger(session.expiresAt) && session.expiresAt > Date.now()
}

function readGuest() {
  try {
    const session = JSON.parse(sessionStorage.getItem(storageKey))
    if (validGuest(session)) return { token: session.token, expiresAt: session.expiresAt }
    sessionStorage.removeItem(storageKey)
  } catch {
    return null
  }
}

function saveGuest(session) {
  guest = session
  try {
    if (session) sessionStorage.setItem(storageKey, JSON.stringify(session))
    else sessionStorage.removeItem(storageKey)
  } catch {
    // Reconnects can still use the in-memory session when browser storage is unavailable.
  }
}

async function getGuest() {
  if (validGuest(guest)) return guest
  if (!pendingGuest) {
    saveGuest(null)
    pendingGuest = fetch(new URL("/guest-session", backendUrl), {
      method: "POST", cache: "no-store", credentials: "omit", redirect: "error",
      referrerPolicy: "no-referrer", signal: AbortSignal.timeout(4000)
    })
      .then(async response => {
        if (!response.ok) throw new Error("Guest session request failed.")
        const suggested = await response.json()
        if (!validGuest(suggested)) throw new Error("Guest session response was invalid.")
        const session = { token: suggested.token, expiresAt: suggested.expiresAt }
        saveGuest(session)
        return session
      })
      .finally(() => {
        pendingGuest = null
      })
  }
  return pendingGuest
}

export const socket = io(backendUrl.origin, {
  reconnectionAttempts: 8,
  reconnectionDelayMax: 3000,
  timeout: 4000,
  auth(callback) {
    getGuest().then(
      session => callback({ token: session.token }),
      () => callback({})
    )
  }
})

socket.on("connect", () => {
  retriedCredential = false
})

socket.on("guest-session-ended", ({ reason } = {}) => {
  if (["expired", "revoked", "replaced"].includes(reason)) saveGuest(null)
})

socket.on("connect_error", error => {
  if (error.data?.code !== "INVALID_GUEST_SESSION" || !guest || retriedCredential) return
  retriedCredential = true
  saveGuest(null)
  socket.connect()
})
