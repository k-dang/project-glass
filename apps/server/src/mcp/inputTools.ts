import {
  InputResult,
  InputPending,
  InputAttachment,
  type ImageMediaType,
  InputRequest,
  inputRequestsOf,
  CheckInResult,
  InboxItem,
} from "@glass/contracts"
import { Context, Duration, Effect, Match, Option, Predicate, Schema, Stream } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { GlobalChat } from "../GlobalChat"
import { InputRevoked } from "../inboxWaits"
import { type GlobalChatCaller, McpCaller, type OutsideAgentCaller } from "./McpCredentials"
import { acting, readsNotForThreads, first, GlassToolFailure } from "./glassTools"
import { forEveryoneButThreads } from "./toolAudience"
import { AskProgress } from "./AskProgress"
import { CHECK_IN_MAX_TIMEOUT_SECONDS, CHECK_IN_TIMEOUT_SECONDS, CheckIns } from "../CheckIns"
import { Inbox } from "../Inbox"
import { ASK_PROGRESS_SECONDS, ASK_TIMEOUT_SECONDS, AgentInputs } from "../AgentInputs"

const ListInbox = Tool.make("list_inbox", {
  description:
    "Lists pending Inbox items with each requested decision or intervention. Document contents are omitted. Blocking requests stop work. Nonblocking requests can be answered later.",
  success: Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        item: InboxItem,
        requests: Schema.Array(InputRequest),
      }),
    ),
  }),
  failure: GlassToolFailure,
}).annotateMerge(readsNotForThreads)

const InputResponse = Schema.Union([InputPending, InputResult, CheckInResult])

const imageMatches = (mediaType: ImageMediaType, data: string) => {
  const bytes = Buffer.from(data, "base64")

  if (bytes.toString("base64") !== data) return false
  const header = bytes.toString("latin1", 0, 12)

  return Match.value(mediaType).pipe(
    Match.when("image/png", () => header.startsWith("\x89PNG\r\n\x1a\n")),
    Match.when("image/jpeg", () => header.startsWith("\xff\xd8\xff")),
    Match.when("image/gif", () => header.startsWith("GIF87a") || header.startsWith("GIF89a")),
    Match.when("image/webp", () => header.startsWith("RIFF") && header.endsWith("WEBP")),
    Match.exhaustive,
  )
}

const MAX_IMAGE_BYTES = 8 * 1024 * 1024

const imageProblem = (attachments: ReadonlyArray<InputAttachment>) => {
  const images = attachments.flatMap((attachment) => ("data" in attachment ? [attachment] : []))
  const bytes = images.reduce((sum, { data }) => sum + Buffer.byteLength(data, "base64"), 0)

  if (bytes > MAX_IMAGE_BYTES) return "Attach at most 8 MiB of images per request."
  const invalid = images.find(({ mediaType, data }) => !imageMatches(mediaType, data))

  return invalid && `${invalid.name} needs valid base64 image data matching its mediaType.`
}

const RequestInput = Tool.make("request_input", {
  description:
    "Ask for a decision or intervention in the Glass Inbox. Use question for choices or free text, approval for Approve/Deny, action for Done/Unable to complete, review for Approve/Request changes. An approval here never grants tool permissions. Attach up to four snapshots as {name, markdown} or {name, mediaType, data} with raw base64 PNG, JPEG, GIF or WebP data. Maximum 8 MiB of images per request. Only outside agents can pass an absolute folder for a git diff review (optional baseRef). Set blocking true to wait with progress notifications, false to get Pending and use get_input_result later. Default timeout is 10 minutes for blocking prompts or 1 hour for reviews and asynchronous requests. Only an explicit positive answer is approval.",
  parameters: Schema.Struct({
    ...InputRequest.fields,
    title: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(2000)),
    message: Schema.optional(Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(8000))),
    choices: Schema.optional(
      Schema.Array(Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(200))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(8),
        Schema.isUnique(),
      ),
    ),
    attachments: Schema.optional(
      Schema.Array(InputAttachment).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
    ),
    folder: Schema.optional(Schema.Trimmed.check(Schema.isNonEmpty())),
    baseRef: Schema.optional(Schema.Trimmed.check(Schema.isNonEmpty())),
    timeoutSeconds: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: CHECK_IN_MAX_TIMEOUT_SECONDS })),
    ),
  }),
  success: InputResponse,
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forEveryoneButThreads)))

const GetInputResult = Tool.make("get_input_result", {
  description:
    "Read your own nonblocking request by requestId. Returns Pending until answered or timed out. Check after other work. Results expire after one hour or when Glass closes.",
  parameters: Schema.Struct({ requestId: Schema.String }),
  success: InputResponse,
  failure: GlassToolFailure,
}).annotateMerge(readsNotForThreads)

const waitingProgress = Effect.gen(function* () {
  const progress = yield* AskProgress.current
  let step = 0

  while (true) {
    step += 1
    yield* progress.notify(step)
    yield* Effect.sleep(Duration.seconds(ASK_PROGRESS_SECONDS))
  }
}).pipe(Effect.ignore)

const callingAsker = McpCaller.current.pipe(
  Effect.flatMap((caller) =>
    Predicate.isTagged(caller, "Thread")
      ? Effect.die("Threads aren't offered the input tools")
      : Effect.succeed(caller),
  ),
)

const ownerOf = (caller: GlobalChatCaller | OutsideAgentCaller) =>
  Match.valueTags(caller, {
    OutsideAgent: ({ agentId }) => "outside:" + agentId,
    GlobalChat: ({ sessionId }) => "global:" + sessionId,
  })

export const InputTools = Toolkit.make(ListInbox, RequestInput, GetInputResult)

export const InputToolHandlers = InputTools.toLayer(
  Effect.gen(function* () {
    const inbox = yield* Inbox
    const agentInputs = yield* AgentInputs
    const checkIns = yield* CheckIns
    const global = yield* GlobalChat

    return InputTools.of({
      list_inbox: () =>
        first(inbox.watch()).pipe(
          Effect.map((items) => ({
            items: items.map((item) => ({
              item,
              requests: inputRequestsOf(item),
            })),
          })),
        ),
      request_input: (args) =>
        Effect.scoped(
          Effect.gen(function* () {
            const {
              type,
              title,
              message,
              blocking,
              choices,
              attachments = [],
              folder,
              baseRef,
              timeoutSeconds,
            } = args

            const caller = yield* callingAsker

            if (choices && type !== "question")
              return yield* new GlassToolFailure({ message: "Only a question accepts choices." })

            if (baseRef && !folder)
              return yield* new GlassToolFailure({ message: "baseRef requires a folder." })

            if (
              folder &&
              (type !== "review" ||
                attachments.length > 0 ||
                !Predicate.isTagged(caller, "OutsideAgent"))
            )
              return yield* new GlassToolFailure({
                message:
                  "Only outside agents can request a folder review. Send attachments separately.",
              })

            const problem = imageProblem(attachments)

            if (problem) return yield* new GlassToolFailure({ message: problem })
            const owner = ownerOf(caller)

            const askedBy = Match.valueTags(caller, {
              OutsideAgent: ({ name }) => name,
              GlobalChat: () => "Global chat",
            })

            const source = {
              session: Predicate.isTagged(caller, "OutsideAgent") ? caller.session : owner,
              asyncOwner: blocking ? null : owner,
              askedBy,
              timeout: Duration.seconds(
                timeoutSeconds ??
                  (type === "review" || !blocking ? CHECK_IN_TIMEOUT_SECONDS : ASK_TIMEOUT_SECONDS),
              ),
            }

            if (blocking) yield* Effect.forkScoped(waitingProgress)

            if (folder)
              return yield* checkIns
                .ask({
                  ...source,
                  folder,
                  baseRef: baseRef ?? null,
                  summary: message ? title + "\n" + message : title,
                })
                .pipe(Effect.mapError((error) => new GlassToolFailure({ message: error.message })))

            const ask = agentInputs
              .ask({
                ...source,
                type,
                title,
                message: message ?? null,
                attachments,
                choices: choices ?? [],
              })
              .pipe(
                Effect.mapError(
                  ({ on }) =>
                    new GlassToolFailure({
                      message: "A request from this " + on + " is already waiting in the Inbox.",
                    }),
                ),
              )

            if (Predicate.isTagged(caller, "OutsideAgent")) return yield* ask

            const ended = global.sessions.pipe(
              Stream.filter((id) => id !== caller.sessionId),
              Stream.runHead,
              Effect.asVoid,
            )

            return yield* ask.pipe(Effect.provideService(InputRevoked, ended))
          }),
        ),
      get_input_result: ({ requestId }) =>
        Effect.gen(function* () {
          const owner = ownerOf(yield* callingAsker)
          const result = yield* agentInputs.result(requestId, owner)

          if (Option.isSome(result)) return result.value
          const review = yield* checkIns.result(requestId, owner)

          if (Option.isSome(review)) return review.value

          return yield* new GlassToolFailure({
            message: "No current request with that ID belongs to this caller.",
          })
        }),
    })
  }),
)
