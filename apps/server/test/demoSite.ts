import { Effect } from "effect"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { listenLocally } from "./ports.ts"

const page = (greeting: string) =>
  [
    "<!doctype html><html><head><title>Greeter</title><style>",
    "body{margin:0;font-family:system-ui,sans-serif;background:#f4f4f5;color:#18181b}",
    "main{max-width:32rem;margin:4rem auto;padding:2rem;background:#fff;border-radius:12px;box-shadow:0 1px 3px #0002}",
    "h1{font-size:2.5rem;margin:0 0 1rem}p{color:#52525b}",
    "</style></head><body><main>",
    `<h1>${greeting}, world</h1>`,
    "<p>The greeter says hello to whoever opens this page.</p>",
    "</main></body></html>",
  ].join("")

export const startDemoSite = Effect.suspend(() => {
  // WARNING: Climbs to test/ so it resolves both from this source and from the bundled demo helper.
  const screenshots = {
    main: readFileSync(new URL("../test/demoHeadingBefore.png", import.meta.url)),
    fixed: readFileSync(new URL("../test/demoHeadingAfter.png", import.meta.url)),
  }

  return listenLocally(
    createServer((req, res) => {
      const main = req.url?.startsWith("/main/") === true

      if (req.url?.endsWith("/screenshot.png") === true) {
        res.writeHead(200, { "content-type": "image/png" })
        res.end(main ? screenshots.main : screenshots.fixed)

        return
      }

      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end(page(main ? "Helo" : "Hello"))
    }),
  )
})
