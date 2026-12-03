import { NO_HOST_CONNECTION_STATUS } from "@glass/contracts"
import type { Duplex } from "node:stream"
import { createWebSocketStream, WebSocket } from "ws"
import type { TunnelRefusal } from "./sandboxProxy"

export const openSandboxTunnel = (url: string | null) =>
  new Promise<Duplex | TunnelRefusal>((resolve) => {
    if (url === null) return resolve("refused")

    const socket = new WebSocket(url, { perMessageDeflate: false })

    socket.on("error", () => resolve("refused"))
    socket.once("unexpected-response", (request, response) => {
      request.destroy()
      resolve(response.statusCode === NO_HOST_CONNECTION_STATUS ? "stopped" : "refused")
    })
    socket.once("open", () => resolve(createWebSocketStream(socket)))
  })
