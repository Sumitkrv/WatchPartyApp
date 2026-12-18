const { createServer } = require("../../backend/server")
const { loadConfig } = require("../../backend/config")

// Simulate unavailable video titles. This test server has no outbound HTTP traffic.
globalThis.fetch = async () => new Response(null, { status: 404 })

const config = loadConfig()
const server = createServer(config)
server.httpServer.listen(config.port, "127.0.0.1")
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => { void server.close() })
