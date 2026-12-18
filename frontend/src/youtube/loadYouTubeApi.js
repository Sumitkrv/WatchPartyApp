const API_URL = "https://www.youtube.com/iframe_api"
const API_TIMEOUT_MS = 15000

let loadingPromise

export function loadYouTubeApi() {
  if (loadingPromise) return loadingPromise
  if (typeof window.YT?.Player === "function") return Promise.resolve(window.YT)

  loadingPromise = new Promise((resolve, reject) => {
    const existingScript = document.querySelector(`script[src="${API_URL}"]`)
    const script = existingScript ?? document.createElement("script")
    const previousReady = window.onYouTubeIframeAPIReady
    const timeout = window.setTimeout(() => fail("The YouTube API took too long to load."), API_TIMEOUT_MS)

    function cleanup() {
      window.clearTimeout(timeout)
      script.removeEventListener("error", handleError)
      if (window.onYouTubeIframeAPIReady === handleReady) {
        if (previousReady === undefined) delete window.onYouTubeIframeAPIReady
        else window.onYouTubeIframeAPIReady = previousReady
      }
    }

    function fail(message) {
      cleanup()
      if (!existingScript) script.remove()
      reject(new Error(message))
    }

    function handleError() {
      fail("Could not load the YouTube API.")
    }

    function handleReady() {
      if (typeof window.YT?.Player === "function") {
        cleanup()
        resolve(window.YT)
      } else {
        fail("The YouTube API could not initialize.")
      }
      if (typeof previousReady === "function") previousReady.call(window)
    }

    window.onYouTubeIframeAPIReady = handleReady
    script.addEventListener("error", handleError)
    if (!existingScript) {
      script.src = API_URL
      script.async = true
      document.head.append(script)
    }
  }).finally(() => {
    loadingPromise = undefined
  })

  return loadingPromise
}
