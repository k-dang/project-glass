import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { extname } from "node:path"
import { defaultLanguage, greet, isLanguage } from "./greetings.ts"

const types: Record<string, string> = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
}

const pages = ["/index.html", "/page.css", "/page.js"]

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost")
  const path = url.pathname === "/" ? "/index.html" : url.pathname

  if (path === "/greeting") {
    const name = url.searchParams.get("name") ?? ""
    const asked = url.searchParams.get("lang") ?? defaultLanguage
    const language = isLanguage(asked) ? asked : defaultLanguage
    response.writeHead(200, { "content-type": "text/plain; charset=utf-8" })
    response.end(greet(name, language))

    return
  }

  if (!pages.includes(path)) {
    response.writeHead(404)
    response.end()

    return
  }

  response.writeHead(200, { "content-type": types[extname(path)] })
  response.end(await readFile(new URL(`../public${path}`, import.meta.url)))
})

server.listen(4100, () => console.log("http://localhost:4100"))
