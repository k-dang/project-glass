import { Effect } from "effect"
import { createServer } from "node:http"
import { portOf } from "./ports.ts"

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

export const startDemoSite = Effect.acquireRelease(
  Effect.promise(() => {
    const server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end(page(req.url?.startsWith("/main/") ? "Helo" : "Hello"))
    })

    return new Promise<typeof server>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve(server)),
    )
  }),
  (server) =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        }),
    ),
).pipe(Effect.map((server) => `http://127.0.0.1:${portOf(server)}`))
