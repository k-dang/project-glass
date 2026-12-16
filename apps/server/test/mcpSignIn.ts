import { fetch, type RequestInit } from "@effect/platform-node/Undici"
import { Effect, Schema } from "effect"
import { createHash, randomBytes } from "node:crypto"

const send = (url: string | URL, init: RequestInit = {}) =>
  Effect.promise(async () => {
    const response = await fetch(url, { ...init, redirect: "manual" })

    return {
      status: response.status,
      location: response.headers.get("location"),
      body: await response.text(),
    }
  })

const decodeClient = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ client_id: Schema.String })),
)

const decodeToken = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ access_token: Schema.String })),
)

const redirectUri = "http://127.0.0.1:53682/callback"

export const requestSignIn = Effect.fnUntraced(function* (mcp: string, name: string) {
  const origin = new URL(mcp).origin
  const verifier = randomBytes(32).toString("base64url")

  const registered = yield* send(`${origin}/oauth/mcp/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: name, redirect_uris: [redirectUri] }),
  })

  const clientId = decodeClient(registered.body).client_id
  const authorize = new URL(`${origin}/oauth/mcp/authorize`)
  authorize.searchParams.set("response_type", "code")
  authorize.searchParams.set("client_id", clientId)
  authorize.searchParams.set("redirect_uri", redirectUri)
  authorize.searchParams.set(
    "code_challenge",
    createHash("sha256").update(verifier).digest("base64url"),
  )
  authorize.searchParams.set("code_challenge_method", "S256")
  authorize.searchParams.set("state", "sign-in")

  const page = yield* send(authorize)
  const requestId = /request=([0-9a-f-]+)/.exec(page.body)?.[1]

  if (requestId === undefined) return yield* Effect.die("Glass asked no one to approve the sign-in")

  return {
    origin,
    requestId,
    decision: send(`${origin}/oauth/mcp/decision?request=${requestId}`),
    token: (code: string) =>
      send(`${origin}/oauth/mcp/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
          resource: mcp,
        }).toString(),
      }).pipe(Effect.map(({ body }) => decodeToken(body).access_token)),
  }
})
