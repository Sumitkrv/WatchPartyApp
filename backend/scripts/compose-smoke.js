const assert = require("node:assert/strict")
const { once } = require("node:events")
const { io } = require("socket.io-client")

const timeout = () => AbortSignal.timeout(6000)

async function run() {
  const origin = new URL(process.env.COMPOSE_TEST_URL || "http://127.0.0.1:8080")
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) && origin.protocol === "http:")
  const request = (path, options) => fetch(new URL(path, origin), { ...options, signal: timeout() })
  const health = await request("/health")
  assert.equal(health.status, 200)
  assert.equal((await health.text()).trim(), "ok")
  const ready = await request("/ready")
  assert.deepEqual(await ready.json(), { status: "ready" })
  assert.equal(ready.status, 200)

  const page = await request("/room/ABC234")
  assert.equal(page.status, 200)
  const html = await page.text()
  const asset = html.match(/<script[^>]+src="(\/assets\/[^" ]+\.js)"/)?.[1]
  assert.ok(asset, "The invitation URL must return the built frontend")
  const bundle = await request(asset)
  assert.equal(bundle.status, 200)
  assert.match(bundle.headers.get("content-type"), /javascript/)
  await bundle.arrayBuffer()
  assert.equal((await request("/assets/missing.js")).status, 404)

  const issued = await request("/guest-session", { method: "POST", headers: { Origin: origin.origin } })
  assert.equal(issued.status, 201)
  const { token } = await issued.json()
  const socket = io(origin.origin, {
    autoConnect: false, reconnection: false, timeout: 5000, transports: ["polling", "websocket"],
    auth: { token }, extraHeaders: { Origin: origin.origin }
  })
  try {
    const connected = once(socket, "connect", { signal: timeout() })
    // Manager's open event occurs before its transport upgrades.
    const upgraded = once(socket.io, "open", { signal: timeout() }).then(async () => {
      const engine = socket.io.engine
      assert.equal(engine.transport.name, "polling")
      const [transport] = await once(engine, "upgrade", { signal: timeout() })
      assert.equal(transport.name, "websocket")
    })
    socket.connect()
    await Promise.all([connected, upgraded])
    const reply = await socket.timeout(5000).emitWithAck("create-room", { username: "Compose smoke" })
    assert.equal(reply.ok, true)
    assert.ok(Number.isSafeInteger(reply.room.rosterVersion), "Compose should be using Redis storage")
    const invite = await request("/room/" + reply.room.id)
    assert.equal(await invite.text(), html)
    assert.equal((await socket.timeout(5000).emitWithAck("leave-room", { roomId: reply.room.id })).ok, true)
  } finally {
    socket.disconnect()
  }
  console.log("Compose smoke passed: health, Redis readiness, SPA routes, polling upgrade, and room lifecycle")
}

run().catch(error => {
  console.error("Compose smoke failed:", error.message)
  process.exitCode = 1
})
