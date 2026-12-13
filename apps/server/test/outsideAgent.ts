import { fetch, type RequestInit } from "@effect/platform-node/Undici"
import {
  InputPending,
  InputResult,
  CheckInResult,
  type GlassRpcs,
  type InboxItems,
} from "@glass/contracts"
import { Effect, Fiber, Predicate, Redacted, Schema } from "effect"
import type { RpcClient, RpcClientError } from "effect/rpc"
import { createHash, randomBytes } from "node:crypto"
import { inboxWhen } from "./inboxWhen"
import { connectMcp } from "./mcpClient"

type GlassClient = RpcClient.FromGroup<typeof GlassRpcs, RpcClientError.RpcClientError>

type Approver = Pick<GlassClient, "GetMcpEndpoint" | "AnswerOutsideAgentRequest">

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

export const askToConnect = (client: Approver, name = "Claude Code") =>
  Effect.gen(function* () {
    const { url: mcp } = yield* client.GetMcpEndpoint()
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

    if (requestId === undefined)
      return yield* Effect.die("Glass asked no one to approve the sign-in")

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
        }),
    }
  })

export const signIn = (client: Approver, name = "Claude Code") =>
  Effect.gen(function* () {
    const asked = yield* askToConnect(client, name)
    yield* client.AnswerOutsideAgentRequest({ id: asked.requestId, decision: "approve" })
    const decided = yield* asked.decision
    const code = new URL(decided.location ?? "").searchParams.get("code")

    if (code === null) return yield* Effect.die("Glass gave the sign-in no code")

    const granted = yield* asked.token(code)

    return {
      origin: asked.origin,
      token: Redacted.make(decodeToken(granted.body).access_token),
    }
  })

export type SignedIn = Effect.Success<ReturnType<typeof signIn>>

const callTool = <S extends Schema.ConstraintDecoder<unknown>>(
  { origin, token }: SignedIn,
  name: string,
  args: Schema.JsonObject,
  content: S,
) =>
  connectMcp(origin, token, "Claude Code").pipe(
    Effect.flatMap((mcp) => mcp.call(name, args)),
    Effect.map(({ structuredContent }) => Schema.decodeUnknownSync(content)(structuredContent)),
  )

export const requestReview = (
  signedIn: SignedIn,
  title: string,
  markdown: string,
  image: { mediaType: string; data: string },
) =>
  callTool(
    signedIn,
    "request_input",
    {
      type: "review",
      blocking: false,
      title,
      attachments: [
        { name: "design.md", markdown },
        { name: "flow.png", ...image },
      ],
    },
    InputPending,
  )

export const askUser = (
  client: Pick<GlassClient, "WatchInbox">,
  signedIn: SignedIn,
  question: string,
  choices?: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const asking = yield* Effect.forkDetach(
      callTool(
        signedIn,
        "request_input",
        choices
          ? { type: "question", blocking: true, title: question, choices }
          : { type: "question", blocking: true, title: question },
        InputResult,
      ),
    )

    yield* inboxWhen(client, (items) =>
      items.some((item) => Predicate.isTagged(item, "AgentInput") && item.title === question),
    )

    return Fiber.join(asking)
  })

const checkInsFrom = (items: InboxItems, folder: string) =>
  items.flatMap((item) =>
    Predicate.isTagged(item, "CheckIn") && item.folder === folder ? [item] : [],
  )

export const checkIn = (
  client: Pick<GlassClient, "WatchInbox">,
  signedIn: SignedIn,
  folder: string,
  summary: string,
) =>
  Effect.gen(function* () {
    const checking = yield* Effect.forkDetach(
      callTool(
        signedIn,
        "request_input",
        { type: "review", blocking: true, folder, baseRef: "main", title: summary },
        CheckInResult,
      ),
    )

    const items = yield* inboxWhen(client, (shown) => checkInsFrom(shown, folder).length > 0)
    const [shown] = checkInsFrom(items, folder)

    if (shown === undefined) return yield* Effect.die(`No Check-in from ${folder}`)

    return { id: shown.id, answered: Fiber.join(checking) }
  })
