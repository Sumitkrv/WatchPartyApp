const { isIP } = require("node:net")

function normalizeAddress(address) {
  if (typeof address !== "string") return null
  if (address.toLowerCase().startsWith("::ffff:") && isIP(address.slice(7)) === 4) return address.slice(7)
  const family = isIP(address)
  if (family === 4) return address
  if (family === 6 && !address.includes("%")) return new URL("http://[" + address + "]").hostname.slice(1, -1)
  return null
}

function createRequestPolicy({ allowedFrontendOrigins, trustedProxyIps = [], hsts = false }) {
  const origins = new Set(allowedFrontendOrigins)
  const proxies = new Set(trustedProxyIps.map(normalizeAddress).filter(Boolean))

  function clientAddress(request) {
    const peer = normalizeAddress(request.socket.remoteAddress) ?? "unknown"
    if (!proxies.has(peer)) return peer
    const forwarded = request.headers["x-forwarded-for"]
    if (typeof forwarded !== "string") return peer
    // Only the directly connected, configured proxy may supply the final client address.
    return normalizeAddress(forwarded.slice(forwarded.lastIndexOf(",") + 1).trim()) ?? peer
  }

  function applyHeaders(response) {
    response.setHeader("X-Content-Type-Options", "nosniff")
    response.setHeader("X-Frame-Options", "DENY")
    response.setHeader("Referrer-Policy", "no-referrer")
    response.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    if (hsts) response.setHeader("Strict-Transport-Security", "max-age=31536000")
  }

  return {
    clientAddress, applyHeaders,
    originAllowed: origin => origin === undefined || origins.has(origin)
  }
}

module.exports = { createRequestPolicy }
