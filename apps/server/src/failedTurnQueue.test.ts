import { assert, it } from "@effect/vitest"
import {
  AnswerQuestion,
  PartSet,
  type Transcript,
  TurnDone,
  TurnEnded,
  type TurnEnding,
  TurnFailed,
} from "@glass/contracts"
import { DateTime, Effect } from "effect"
import { asyncQuestion } from "./agentHost/codex/codexRequests"
import { sendTo, threadServicesFixture } from "../test/threadServicesFixture"

const failed = TurnFailed.make({ reason: "Usage limit reached" })

const shown = ({ turns, queued }: Transcript) => ({
  turns: turns.map(({ message, ended }) => [message, ended?.ending._tag ?? "running"]),
  queued: queued.map(({ message }) => message),
})

const queuedBehindATurn = Effect.gen(function* () {
  const f = yield* threadServicesFixture
  const { id } = yield* f.create()
  let turn = yield* f.started

  const say = (message: string) => sendTo(f.threads, id, { message, images: [] })

  const now = f.transcripts.read(id).pipe(Effect.map(shown))

  const end = (ending: TurnEnding) =>
    DateTime.now.pipe(
      Effect.flatMap((at) =>
        turn.emit(TurnEnded.make({ turnId: turn.turnId, ended: { at, ending } })),
      ),
      Effect.andThen(
        f.transcript(id, ({ turns }) =>
          turns.some(({ id: turnId, ended }) => turnId === turn.turnId && ended !== null),
        ),
      ),
      Effect.andThen(now),
    )

  const next = f.started.pipe(
    Effect.map((started) => {
      turn = started

      return started.input.message
    }),
  )

  yield* say("First")
  yield* say("Second")

  return { f, id, say, end, next, now, first: turn }
})

it.live("keeps holding Queued messages after Glass restarts", () =>
  Effect.gen(function* () {
    const { f, id, end, next } = yield* queuedBehindATurn

    const held = { turns: [["Start", "Failed"]], queued: ["First", "Second"] }
    assert.deepStrictEqual(yield* end(failed), held)

    const { threads, transcripts } = yield* f.restart
    assert.deepStrictEqual(shown(yield* transcripts.read(id)), held)

    yield* sendTo(threads, id, { message: "Try again", images: [] })
    assert.equal(yield* next, "Try again")
  }),
)

it.live("sends the rest in order once the message sent after a failure succeeds", () =>
  Effect.gen(function* () {
    const { say, end, next, now } = yield* queuedBehindATurn
    yield* end(failed)

    yield* say("Try again")
    assert.equal(yield* next, "Try again")
    yield* end(TurnDone.make({}))
    assert.equal(yield* next, "First")
    yield* end(TurnDone.make({}))
    assert.equal(yield* next, "Second")

    assert.deepStrictEqual(yield* now, {
      turns: [
        ["Start", "Failed"],
        ["Try again", "Done"],
        ["First", "Done"],
        ["Second", "running"],
      ],
      queued: [],
    })
  }),
)

it.live(
  "starts the next Queued message on the harness the Thread switched to as its Turn ran",
  () =>
    Effect.gen(function* () {
      const { f, id, end, next } = yield* queuedBehindATurn
      yield* f.threads.changeModel(id, { harness: "codex", model: null, effort: null })

      yield* end(failed)
      assert.equal(yield* next, "First")

      assert.deepStrictEqual(yield* end(failed), {
        turns: [
          ["Start", "Failed"],
          ["First", "Failed"],
        ],
        queued: ["Second"],
      })
    }),
)

it.live("starts nothing when the harness is switched after the failure", () =>
  Effect.gen(function* () {
    const { f, id, end, now } = yield* queuedBehindATurn
    const held = yield* end(failed)

    yield* f.threads.changeModel(id, { harness: "codex", model: null, effort: null })

    assert.deepStrictEqual(yield* now, held)
  }),
)

it.live("holds the answer to an async Question its failed Turn never took in", () =>
  Effect.gen(function* () {
    const { f, id, end, first } = yield* queuedBehindATurn
    const question = asyncQuestion("question-1", [{ title: "Which branch?", options: ["main"] }])
    yield* first.emit(PartSet.make({ turnId: first.turnId, index: 0, part: question }))
    yield* f.transcript(id, ({ waiting }) => waiting.length === 1)

    yield* f.threads.answer(
      id,
      question.requestId,
      AnswerQuestion.make({ answers: [{ chosen: ["main"], text: null }] }),
    )

    assert.deepStrictEqual(yield* end(failed), {
      turns: [["Start", "Failed"]],
      queued: ["First", "Second", "Which branch?\nmain"],
    })
  }),
)
