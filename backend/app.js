const express = require("express")
const cors = require("cors")
const { appError, rateLimitError, internalError } = require("./appErrors")

function createApp(allowedFrontendOrigins, sessions, policy, rateGuards, readiness = async () => true, isDraining = () => false) {
  const app = express()
  app.disable("x-powered-by")
  app.use((request, response, next) => {
    policy.applyHeaders(response)
    response.set("Cache-Control", "no-store")
    if (!policy.originAllowed(request.headers.origin)) {
      return response.status(403).json(appError("ORIGIN_NOT_ALLOWED", "This browser origin is not allowed."))
    }
    next()
  })
  app.use(cors({ origin: allowedFrontendOrigins, methods: ["GET", "POST"], allowedHeaders: ["Content-Type"] }))

  app.post("/guest-session", async (request, response) => {
    if (isDraining()) return response.status(503).json(appError("SERVER_DRAINING", "The server is restarting. Please try again."))
    const retryAfterMs = await rateGuards.session(policy.clientAddress(request))
    if (retryAfterMs) {
      return response.set("Retry-After", String(Math.ceil(retryAfterMs / 1000))).status(429).json(rateLimitError(retryAfterMs))
    }
    const { "content-length": length, "transfer-encoding": encoding } = request.headers
    if (encoding || (length && length !== "0")) {
      return response.status(400).json(appError("INVALID_PAYLOAD", "A guest session request must have an empty body."))
    }

    const session = await sessions.issue()
    if (!session) return response.status(503).json(appError("SESSION_CAPACITY", "The server has reached its guest limit. Try again later."))
    response.status(201).json(session)
  })

  app.get("/health", (_request, response) => {
    response.json({ status: "ok" })
  })
  app.get("/ready", async (_request, response) => {
    const ready = await readiness()
    response.status(ready ? 200 : 503).json({ status: ready ? "ready" : "unavailable" })
  })

  app.use((_request, response) => response.status(404).json(appError("NOT_FOUND", "This endpoint does not exist.")))
  app.use((_error, _request, response, _next) => {
    if (_error.storageUnavailable) {
      return response.status(503).json(appError("STORAGE_UNAVAILABLE", "Shared storage is temporarily unavailable. Please try again."))
    }
    const result = internalError("HTTP request")
    if (response.headersSent) return response.end()
    response.status(500).json(result)
  })

  return app
}

module.exports = { createApp }
