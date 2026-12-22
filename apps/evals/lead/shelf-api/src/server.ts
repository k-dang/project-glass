import { createServer } from "node:http"
import { listBooks } from "./books.ts"

createServer((request, response) => {
  if (request.method !== "GET" || request.url !== "/api/books") {
    response.writeHead(404).end()

    return
  }

  response.setHeader("content-type", "application/json")
  response.end(JSON.stringify(listBooks()))
}).listen(3000)
