import type { Image } from "@glass/contracts"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const demoImages = {
  sketch: "demoSketch.png",
  recording: "demoRecording.webm",
}

export const demoImagePath = (file: string) =>
  fileURLToPath(new URL(`../test/${file}`, import.meta.url))

export const readDemoSketch = () => readFileSync(demoImagePath(demoImages.sketch))

export const demoSketch = (): Image => ({
  mediaType: "image/png",
  data: readDemoSketch().toString("base64"),
})
