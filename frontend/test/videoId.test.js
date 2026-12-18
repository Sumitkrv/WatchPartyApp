import { describe, expect, test } from "vitest"
import { parseYouTubeVideoId } from "../src/youtube/videoId"

const ID = "a_B-cD3EfG4"

describe("parseYouTubeVideoId", () => {
  test.each([
    ID,
    ` ${ID} `,
    `https://www.youtube.com/watch?feature=share&v=${ID}&t=14`,
    `https://m.youtube.com/watch?v=${ID}`,
    `www.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}?si=example#t=10`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://youtube.com/shorts/${ID}/?feature=share`
  ])("extracts an ID from %s", value => {
    expect(parseYouTubeVideoId(value)).toBe(ID)
  })

  test.each([
    undefined,
    0,
    "",
    "abcdefghij",
    "abcdefghij!",
    `https://youtube.com.example/watch?v=${ID}`,
    `https://youtube.com@other.example/watch?v=${ID}`,
    `https://user@youtube.com/watch?v=${ID}`,
    `https://other.example/?next=https://youtube.com/watch?v=${ID}`,
    `ftp://www.youtube.com/watch?v=${ID}`,
    "https://www.youtube.com/watch",
    "https://www.youtube.com/watch?v=too-short",
    `https://www.youtube.com/playlist?v=${ID}`,
    `https://youtu.be/${ID}/extra`
  ])("rejects %s", value => {
    expect(parseYouTubeVideoId(value)).toBeNull()
  })
})
