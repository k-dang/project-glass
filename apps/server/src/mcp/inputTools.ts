import {
  InputResult,
  InputPending,
  InputAttachment,
  type ImageMediaType,
  InputRequest,
  CheckInResult,
  InboxItems,
} from "@glass/contracts"
import { Context, Duration, Effect, Option, Predicate, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { McpCaller } from "./McpCredentials"
import { acting, readOnly, readsNotForThreads, first, GlassToolFailure } from "./glassTools"
import { forOutsideAgents } from "./toolAudience"
import { AskProgress } from "./AskProgress"
import { CHECK_IN_MAX_TIMEOUT_SECONDS, CHECK_IN_TIMEOUT_SECONDS, CheckIns } from "../CheckIns"
import { imageTypeOf, MAX_IMAGE_BYTES } from "../imageFiles"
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

  return bytes.toString("base64") === data && imageTypeOf(bytes) === mediaType
}

const imageProblem = (attachments: ReadonlyArray<InputAttachment>) => {
  const images = attachments.flatMap((attachment) => ("data" in attachment ? [attachment] : []))
  const bytes = images.reduce((sum, { data }) => sum + Buffer.byteLength(data, "base64"), 0)

  if (bytes > MAX_IMAGE_BYTES) return "Attach at most 8 MiB of images per request."
  const invalid = images.find(({ mediaType, data }) => !imageMatches(mediaType, data))

  return invalid && `${invalid.name} needs valid base64 image data matching its mediaType.`
}

const RequestInput = Tool.make("request_input", {
  description:
    "Asks the user for a decision or action in the Glass Inbox and waits for the answer. With blocking false it returns Pending at once, and get_input_result gives the answer later. An approval here never grants tool permissions, and only an explicit positive answer is approval.",
  parameters: Schema.Struct({
    ...InputRequest.fields,
    type: InputRequest.fields.type.annotate({
      description:
        "question for choices or free text, approval for Approve or Deny, action for Done or Unable to complete, review for Approve or Request changes.",
    }),
    title: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(2000)),
    message: Schema.optionalKey(
      Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(8000)),
    ),
    choices: Schema.optionalKey(
      Schema.Array(Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(200))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(8),
        Schema.isUnique(),
      ),
    ),
    attachments: Schema.optionalKey(
      Schema.Array(InputAttachment).check(Schema.isMinLength(1), Schema.isMaxLength(4)).annotate({
        description:
          "Up to four snapshots: {name, markdown}, or {name, mediaType, data} with raw base64 PNG, JPEG, GIF or WebP data, at most 8 MiB of images in all.",
      }),
    ),
    folder: Schema.optionalKey(
      Schema.Trimmed.check(Schema.isNonEmpty()).annotate({
        description: "For a review of a git diff: the folder's absolute path.",
      }),
    ),
    baseRef: Schema.optionalKey(
      Schema.Trimmed.check(Schema.isNonEmpty()).annotate({
        description:
          "With folder: the branch or commit to diff against. Defaults to origin's default branch.",
      }),
    ),
    timeoutSeconds: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: CHECK_IN_MAX_TIMEOUT_SECONDS }),
      ).annotate({
        description: `Defaults to ${ASK_TIMEOUT_SECONDS} when blocking, or ${CHECK_IN_TIMEOUT_SECONDS} for a review or when not blocking.`,
      }),
    ),
  }),
  success: InputResponse,
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forOutsideAgents)))

const GetInputResult = Tool.make("get_input_result", {
  description:
    "Gets the answer to a request you made with blocking false, or Pending until the user answers or it times out. The result expires an hour after that, or when Glass closes.",
  parameters: Schema.Struct({
    requestId: Schema.String.annotate({
      description: "The requestId that request_input returned with Pending.",
    }),
  }),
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
