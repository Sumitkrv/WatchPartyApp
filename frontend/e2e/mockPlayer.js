// Playwright evaluates this function in the browser before React loads.
export function installPlayerMock() {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { async writeText(text) { window.copiedInvitation = text } }
  })

  window.YT = {
    Player: class {
      constructor(element, { events }) {
        this.element = element
        this.events = events
        this.state = -1
        this.rate = 1
        this.seconds = 0
        this.videoId = ""
        this.startedAt = 0
        element.dataset.testid = "mock-youtube"
        queueMicrotask(() => events.onReady({ target: this }))
      }

      cueVideoById(videoId, position) {
        this.videoId = videoId
        this.element.dataset.video = videoId
        this.seekTo(position)
        this.changeState(5)
      }

      seekTo(position) {
        this.seconds = position
        this.startedAt = performance.now()
        this.element.dataset.position = String(position)
      }

      changeState(state) {
        this.state = state
        this.element.dataset.state = String(state)
        queueMicrotask(() => this.events.onStateChange({ target: this, data: state }))
      }

      playVideo() {
        this.startedAt = performance.now()
        this.changeState(1)
      }

      pauseVideo() {
        this.seconds = this.getCurrentTime()
        this.changeState(2)
      }

      getCurrentTime() { return this.seconds + (this.state === 1 ? (performance.now() - this.startedAt) * this.rate / 1000 : 0) }
      getVideoUrl() { return this.videoId && `https://www.youtube.com/watch?v=${this.videoId}` }
      getPlayerState() { return this.state }
      getDuration() { return 600 }
      getPlaybackRate() { return this.rate }
      getAvailablePlaybackRates() { return [0.5, 1, 1.5, 2] }
      setPlaybackRate(rate) { this.rate = rate }
      destroy() { this.element.remove() }
    }
  }
}
