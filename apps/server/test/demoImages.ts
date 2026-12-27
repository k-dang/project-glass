import type { Image } from "@glass/contracts"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const demoImages = {
  before: "demoHeadingBefore.png",
  after: "demoHeadingAfter.png",
  sketch: "demoSketch.png",
  recording: "demoRecording.webm",
}

export const demoImagePath = (file: string) =>
  fileURLToPath(new URL(`../test/${file}`, import.meta.url))

export const readDemoImage = (name: keyof typeof demoImages) =>
  readFileSync(demoImagePath(demoImages[name]))

export const demoSketch = (): Image => ({
  mediaType: "image/png",
  data: readDemoImage("sketch").toString("base64"),
})
