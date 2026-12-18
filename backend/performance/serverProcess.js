const { monitorEventLoopDelay, performance } = require("node:perf_hooks")
const { once } = require("node:events")
const { createServer } = require("../server")
const { loadConfig } = require("../config")

async function main() {
  const config = loadConfig()
  const app = createServer(config)
  const lag = monitorEventLoopDelay({ resolution: 10 })
  await app.start()
  app.httpServer.listen(0, "127.0.0.1")
  await once(app.httpServer, "listening")
  process.send({ type: "listening", url: `http://127.0.0.1:${app.httpServer.address().port}` })

  let start
  let cpu
  let peakRss
  let interval
  process.on("message", async ({ type }) => {
    if (type === "measure") {
      start = performance.now()
      cpu = process.cpuUsage()
      peakRss = process.memoryUsage.rss()
      lag.enable()
      interval = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage.rss()) }, 250)
      process.send({ type: "measuring" })
    } else if (type === "sample") {
      const elapsed = performance.now() - start
      const { user, system } = process.cpuUsage(cpu)
      lag.disable()
      clearInterval(interval)
      process.send({ type: "metrics", cpuPercentOfOneCore: (user + system) / elapsed / 10,
        peakRssMiB: Math.max(peakRss, process.memoryUsage.rss()) / 1024 ** 2,
        eventLoopLagP95Ms: lag.percentile(95) / 1e6, eventLoopLagMaxMs: lag.max / 1e6 })
    } else if (type === "stop") {
      clearInterval(interval)
      await app.close()
      process.disconnect()
    }
  })
  process.once("disconnect", () => {
    clearInterval(interval)
    void app.close()
  })
}

main().catch(() => {
  console.error("The local benchmark backend could not start.")
  process.exitCode = 1
  process.disconnect()
})
