const timers = require("node:timers")
const { createGuestSessions } = require("./guestSessions")
const { createRateGuards } = require("./rateLimit")
const { createRoomManager } = require("./roomManager")

function createMemoryStorage(config) {
  return {
    rooms: createRoomManager({ ...config, timers: config.timers ?? timers, chatRateLimit: config.rates.chat }),
    sessions: createGuestSessions(config.guestSessionTtlMs, config.limits.maxGuestSessions),
    rateGuards: createRateGuards(config.rates)
  }
}

module.exports = { createMemoryStorage }
