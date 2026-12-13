import {
  type InputPending,
  type InputAttachment,
  InputAnswered,
  InputCancelled,
  type InputResult,
  InputTimedOut,
  AgentInput,
  type AgentInputAnswer,
  AgentInputNotWaiting,
} from "@glass/contracts"
import { Context, DateTime, type Duration, Effect, Layer, Match, Option, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { type AlreadyWaiting, inboxWaitsOf } from "./inboxWaits"

export const ASK_TIMEOUT_SECONDS = 10 * 60

// WARNING: Shorter than the minute a typical MCP client waits on a call; each notification resets that wait, so Glass's limit ends the call.
export const ASK_PROGRESS_SECONDS = 15

interface WaitingInput {
  readonly request: AgentInput
  readonly attachments: ReadonlyArray<InputAttachment>
}

const decisions = {
  approval: ["Approve", "Deny"],
  action: ["Done", "Unable to complete"],
  review: ["Approve", "Request changes"],
} as const

export class AgentInputs extends Context.Service<
  AgentInputs,
  {
    readonly ask: (
      input: Pick<AgentInput, "title" | "type" | "message" | "choices" | "askedBy"> & {
        readonly attachments: ReadonlyArray<InputAttachment>
        readonly asyncOwner: string | null
        readonly session: string
        readonly timeout: Duration.Duration
      },
    ) => Effect.Effect<InputResult | InputPending, AlreadyWaiting>
    readonly result: (
      id: string,
      owner: string,
    ) => Effect.Effect<Option.Option<InputResult | InputPending>>
    readonly attachments: (
      id: string,
    ) => Effect.Effect<ReadonlyArray<InputAttachment>, AgentInputNotWaiting>
    readonly answer: (
      id: string,
      answer: AgentInputAnswer,
    ) => Effect.Effect<void, AgentInputNotWaiting>
    readonly watch: () => Stream.Stream<ReadonlyArray<AgentInput>>
    readonly cancelAll: () => Effect.Effect<void>
  }
>()("@glass/server/AgentInputs") {
  static readonly layer = Layer.effect(
    AgentInputs,
    Effect.gen(function* () {
      const waits = yield* inboxWaitsOf<WaitingInput, InputResult>({
        idOf: ({ request }) => request.id,
        timedOut: InputTimedOut.make({}),
        cancelled: InputCancelled.make({}),
      })

      return AgentInputs.of({
        ask: Effect.fnUntraced(function* ({
          session,
          timeout,
          asyncOwner,
          attachments,
          choices,
          ...prompt
        }) {
          const asked = AgentInput.make({
            ...prompt,
            choices: prompt.type === "question" ? choices : decisions[prompt.type],
            attachments: attachments.map(({ name }) => ({ name })),
            id: randomUUID(),
            blocking: asyncOwner === null,
            since: yield* DateTime.now,
          })

          return yield* waits.wait({ request: asked, attachments }, session, timeout, asyncOwner)
        }),
        result: waits.result,
        attachments: (id) =>
          waits.find(id).pipe(
            Effect.flatMap(Effect.fromOption(() => new AgentInputNotWaiting())),
            Effect.map(({ attachments }) => attachments),
          ),
        answer: Effect.fnUntraced(function* (id, given) {
          const request = yield* waits.find(id)

          const answered = Option.flatMap(request, ({ request: { choices, type } }) =>
            Match.value(given).pipe(
              Match.tag("Choice", ({ choice, context }) =>
                choices.includes(choice)
                  ? Option.some(
                      InputAnswered.make(
                        context
                          ? { answer: choice, by: "choice", context }
                          : { answer: choice, by: "choice" },
                      ),
                    )
                  : Option.none(),
              ),
              Match.tag("Text", ({ text }) =>
                type === "question"
                  ? Option.some(InputAnswered.make({ answer: text, by: "text" }))
                  : Option.none(),
              ),
              Match.exhaustive,
            ),
          )

          if (Option.isNone(answered) || !(yield* waits.resolve(id, answered.value)))
            yield* new AgentInputNotWaiting()
        }),
        watch: () => waits.watch().pipe(Stream.map((items) => items.map(({ request }) => request))),
        cancelAll: waits.cancelAll,
      })
    }),
  )
}
