import { Effect } from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import { HttpEffect, type HttpServerRequest } from "effect/http"
import { createHash } from "node:crypto"

export const MCP_PATH = "/mcp"

export const digest = (bearer: string) => createHash("sha256").update(bearer).digest("hex")

export const SESSION_HEADER = "mcp-session-id"

export const ownsSession = (
  request: HttpServerRequest.HttpServerRequest,
  ownedSessions: ReadonlySet<string>,
) => {
  const session = request.headers[SESSION_HEADER]

  return session === undefined || ownedSessions.has(session)
}

export const trackSession = (ownedSessions: Set<string>) =>
  HttpEffect.appendPreResponseHandler((request, final) =>
    Effect.sync(() => {
      const session = request.headers[SESSION_HEADER]

      if (request.method === "DELETE" && session !== undefined && final.status === 204) {
        ownedSessions.delete(session)
      } else if (request.method === "POST" && session === undefined && final.status === 200) {
        const opened = final.headers[SESSION_HEADER]

        if (opened !== undefined) ownedSessions.add(opened)
      }

      return final
    }),
  )

export const mcpProtocol = McpProtocol.v2025_11_25

export const glassMcpHttp = () =>
  McpServer.layerHttp({
    name: "glass",
    version: "1.0.0",
    path: MCP_PATH,
    protocols: [mcpProtocol],
    allowedOrigins: [],
    allowSessionTermination: true,
  })
