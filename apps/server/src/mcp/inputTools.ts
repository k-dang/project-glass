import {
  InputResult,
  InputPending,
  InputAttachment,
  type ImageMediaType,
  InputRequest,
  CheckInResult,
  InboxItems,
} from "@glass/contracts"
import { Context, Duration, Effect, Match, Option, Predicate, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { McpCaller } from "./McpCredentials"
import { acting, readOnly, readsNotForThreads, first, GlassToolFailure } from "./glassTools"
import { forOutsideAgents } from "./toolAudience"
import { AskProgress } from "./AskProgress"
import { CHECK_IN_MAX_TIMEOUT_SECONDS, CHECK_IN_TIMEOUT_SECONDS, CheckIns } from "../CheckIns"
import { Inbox } from "../Inbox"
import { ASK_PROGRESS_SECONDS, ASK_TIMEOUT_SECONDS, AgentInputs } from "../AgentInputs"

const ListInbox = Tool.make("list_inbox", {
  description:
    "Lists what agents outside Glass wait on the user for: their requests, folder reviews and connection requests. What Glass's own Threads, Leads and Global chat need is not here. Document contents are omitted. A blocking request stops its agent; the user can answer others later.",
  success: Schema.Struct({ items: InboxItems }),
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
    "Ask for a decision or intervention in the Glass Inbox. Use question for choices or free text, approval for Approve/Deny, action for Done/Unable to complete, review for Approve/Request changes. An approval here never grants tool permissions. Attach up to four snapshots as {name, markdown} or {name, mediaType, data} with raw base64 PNG, JPEG, GIF or WebP data. Maximum 8 MiB of images per request. Pass an absolute folder for a git diff review (optional baseRef). Set blocking true to wait with progress notifications, false to get Pending and use get_input_result later. Default timeout is 10 minutes for blocking prompts or 1 hour for reviews and asynchronous requests. Only an explicit positive answer is approval.",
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
}).annotateMerge(acting.pipe(Context.merge(forOutsideAgents)))

const GetInputResult = Tool.make("get_input_result", {
  description:
    "Read your own nonblocking request by requestId. Returns Pending until answered or timed out. Check after other work. Results expire after one hour or when Glass closes.",
  parameters: Schema.Struct({ requestId: Schema.String }),
  success: InputResponse,
  failure: GlassToolFailure,
}).annotateMerge(readOnly.pipe(Context.merge(forOutsideAgents)))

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
    Predicate.isTagged(caller, "OutsideAgent")
      ? Effect.succeed(caller)
      : new GlassToolFailure({
          message: "Only outside agents ask in the Inbox. Ask the user a Question instead.",
        }),
  ),
)

export const InputTools = Toolkit.make(ListInbox, RequestInput, GetInputResult)

export const InputToolHandlers = InputTools.toLayer(
  Effect.gen(function* () {
    const inbox = yield* Inbox
    const agentInputs = yield* AgentInputs
    const checkIns = yield* CheckIns

    return InputTools.of({
      list_inbox: () => first(inbox.watch()).pipe(Effect.map((items) => ({ items }))),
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

            if (folder && (type !== "review" || attachments.length > 0))
              return yield* new GlassToolFailure({
                message: "Only a review accepts a folder. Send attachments separately.",
              })

            const problem = imageProblem(attachments)

            if (problem) return yield* new GlassToolFailure({ message: problem })

            const source = {
              session: caller.session,
              asyncOwner: blocking ? null : caller.agentId,
              askedBy: caller.name,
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

            return yield* agentInputs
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
          }),
        ),
      get_input_result: ({ requestId }) =>
        Effect.gen(function* () {
          const { agentId } = yield* callingAsker
          const result = yield* agentInputs.result(requestId, agentId)

          if (Option.isSome(result)) return result.value
          const review = yield* checkIns.result(requestId, agentId)

          if (Option.isSome(review)) return review.value

          return yield* new GlassToolFailure({
            message: "No current request with that ID belongs to this caller.",
          })
        }),
    })
  }),
)
