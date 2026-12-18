const assert = require("node:assert/strict")
const { test } = require("node:test")
const { createYouTubeTitleLookup } = require("../youtubeMetadata")

test("queue titles use a fixed YouTube oEmbed URL and cache concurrent public metadata", async () => {
  const requests = []
  const lookup = createYouTubeTitleLookup(async (url, options) => {
    requests.push([url, options])
    return { ok: true, json: async () => ({ title: "  Public video  ", html: "<p>Unused markup</p>" }) }
  })
  assert.equal(await lookup("https://youtu.be/M7lc1UVf-VE"), null)
  assert.deepEqual(await Promise.all([lookup("M7lc1UVf-VE"), lookup("M7lc1UVf-VE")]), ["Public video", "Public video"])
  assert.equal(await lookup("M7lc1UVf-VE"), "Public video")
  assert.equal(requests.length, 1)
  const [[url, options]] = requests
  assert.equal(url.origin + url.pathname, "https://www.youtube.com/oembed")
  assert.equal(url.searchParams.get("url"), "https://www.youtube.com/watch?v=M7lc1UVf-VE")
  assert.equal(options.redirect, "error")
})

test("missing titles fall back and can be retrieved after the short cache lifetime", async () => {
  let now = 0
  let attempts = 0
  const lookup = createYouTubeTitleLookup(async () => {
    if (++attempts === 1) throw new Error("provider unavailable")
    return { ok: true, json: async () => ({ title: "Available" }) }
  }, () => now)
  assert.equal(await lookup("M7lc1UVf-VE"), null)
  assert.equal(await lookup("M7lc1UVf-VE"), null)
  assert.equal(attempts, 1)
  now = 30_000
  assert.equal(await lookup("M7lc1UVf-VE"), "Available")
})
