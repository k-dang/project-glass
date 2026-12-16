import {
  InputPending,
  InputResult,
  CheckInResult,
  type GlassRpcs,
  type InboxItems,
} from "@glass/contracts"
import { Effect, Fiber, Predicate, Redacted, Schema } from "effect"
import type { RpcClient, RpcClientError } from "effect/rpc"
import { inboxWhen } from "./inboxWhen"
import { connectMcp } from "./mcpClient"
import { requestSignIn } from "./mcpSignIn"

type GlassClient = RpcClient.FromGroup<typeof GlassRpcs, RpcClientError.RpcClientError>

type Approver = Pick<GlassClient, "GetMcpEndpoint" | "AnswerOutsideAgentRequest">

export const askToConnect = (client: Approver, name = "Claude Code") =>
  client.GetMcpEndpoint().pipe(Effect.flatMap(({ url }) => requestSignIn(url, name)))

export const signIn = (client: Approver, name = "Claude Code") =>
  Effect.gen(function* () {
    const asked = yield* askToConnect(client, name)
    yield* client.AnswerOutsideAgentRequest({ id: asked.requestId, decision: "approve" })
    const decided = yield* asked.decision
    const code = new URL(decided.location ?? "").searchParams.get("code")

    if (code === null) return yield* Effect.die("Glass gave the sign-in no code")

    return { origin: asked.origin, token: Redacted.make(yield* asked.token(code)) }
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
