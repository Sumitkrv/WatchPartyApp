const { log } = require("./logger")

function appError(code, message, details) {
  const error = { code, message }
  if (details?.retryAfterMs !== undefined) error.retryAfterMs = details.retryAfterMs
  return { ok: false, error }
}

function rateLimitError(retryAfterMs) {
  return appError("RATE_LIMITED", "Too many requests. Wait a moment and try again.", { retryAfterMs })
}

function storageBusyError() {
  return appError("STORAGE_BUSY", "The room is busy. Please try again.")
}

function internalError(operation) {
  // Operation is a server-defined label. Never log the exception, headers, or incoming payload.
  log("error", "request_failed", { operation, code: "INTERNAL_ERROR" })
  return appError("INTERNAL_ERROR", "The server could not complete the request. Try again.")
}

function reply(acknowledge, response) {
  if (typeof acknowledge === "function") acknowledge(response)
}

module.exports = { appError, rateLimitError, storageBusyError, internalError, reply }
