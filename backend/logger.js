function log(level, event, fields = {}) {
  const entry = JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...fields })
  const write = level === "error" || level === "warn" ? console.error : console.log
  write(entry)
}

module.exports = { log }
