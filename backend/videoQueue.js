const { randomUUID } = require("node:crypto")
const { appError: roomError } = require("./appErrors")
const { isYouTubeVideoId } = require("./requestValidation")

function createVideoQueue(capacity, stored, clock = Date.now) {
  const items = stored?.items ?? []
  let version = stored?.version ?? 0

  function snapshot() {
    return { items: items.slice(), capacity, version }
  }

  function changed() {
    version++
    return { ok: true, queue: snapshot(), changed: true }
  }

  function add(videoId, addedBy, currentVideoId) {
    if (!isYouTubeVideoId(videoId)) return roomError("INVALID_VIDEO", "Enter a valid YouTube link or video ID.")
    if (videoId === currentVideoId || items.some(item => item.videoId === videoId)) {
      return roomError("DUPLICATE_VIDEO", "This video is already playing or in the queue.")
    }
    if (items.length >= capacity) return roomError("QUEUE_FULL", "The video queue is full.")
    items.push({ id: randomUUID(), videoId, addedBy, createdAt: clock() })
    return changed()
  }

  function remove(itemId) {
    const index = items.findIndex(item => item.id === itemId)
    if (index === -1) return roomError("QUEUE_ITEM_NOT_FOUND", "That video is no longer in the queue.")
    items.splice(index, 1)
    return changed()
  }

  function move(itemId, toIndex, queueVersion) {
    if (queueVersion !== version) return roomError("STALE_QUEUE", "The queue changed. Review the order and try again.")
    if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= items.length) {
      return roomError("INVALID_QUEUE_POSITION", "Choose a position within the queue.")
    }
    const index = items.findIndex(item => item.id === itemId)
    if (index === -1) return roomError("QUEUE_ITEM_NOT_FOUND", "That video is no longer in the queue.")
    if (index === toIndex) return { ok: true, queue: snapshot(), changed: false }
    const [item] = items.splice(index, 1)
    items.splice(toIndex, 0, item)
    return changed()
  }

  function removeVideo(videoId) {
    const item = items.find(entry => entry.videoId === videoId)
    return item && remove(item.id)
  }

  return {
    snapshot, add, remove, move, removeVideo,
    get version() { return version },
    first: () => items[0],
    find: itemId => items.find(item => item.id === itemId)
  }
}

module.exports = { createVideoQueue }
