import { assert, it } from "@effect/vitest"
import {
  AnswerQuestion,
  type MessageWithContext,
  PartSet,
  QuestionAnswered,
  QuestionPart,
  SteerPart,
  type Transcript,
  TurnDone,
  TurnEnded,
} from "@glass/contracts"
import { DateTime, Effect, Exit, Predicate } from "effect"
import { asyncQuestion } from "./agentHost/codex/codexRequests"
import { noneSettled, sendTo, threadServicesFixture } from "../test/threadServicesFixture"
import { until } from "../test/until"

const question = asyncQuestion("question-1", [{ title: "Which branch?", options: ["main", "dev"] }])

const main = AnswerQuestion.make({ answers: [{ chosen: ["main"], text: null }] })

const answerMessage = {
  message: "Which branch?\nmain",
  images: [],
  context: QuestionAnswered.make({ requestId: question.requestId }),
}

const statusIn = ({ turns }: Transcript) =>
  turns.flatMap(({ parts }) =>
    parts.flatMap((part) => (Predicate.isTagged(part, "Question") ? [part.status] : [])),
  )[0]

const sentIn = ({ turns }: Transcript) => turns.map(({ message }) => message)

const asked = Effect.gen(function* () {
  const f = yield* threadServicesFixture
  const { id } = yield* f.create()
  const turn = yield* f.started
  yield* turn.emit(PartSet.make({ turnId: turn.turnId, index: 0, part: question }))
  yield* f.transcript(id, ({ waiting }) => waiting.length === 1)

  const end = (handedBack: ReadonlyArray<MessageWithContext> = [], { emit, turnId } = turn) =>
    DateTime.now.pipe(
      Effect.flatMap((at) =>
        emit({
          ...TurnEnded.make({ turnId, ended: { at, ending: TurnDone.make({}) } }),
          steersNotTakenIn: handedBack,
        }),
      ),
    )

  return { f, id, turn, end }
})

const ended = ({ turns }: Transcript) => turns[0]?.ended?.ending._tag === "Done"

it.live("keeps the Question open past its Turn and a restart, then sends one answer", () =>
  Effect.gen(function* () {
    const { f, id, end } = yield* asked
    yield* end()
    yield* f.transcript(id, ended)

    const { threads } = yield* f.restart
    const open = yield* f.transcript(id, ({ turns }) => turns.length === 1, threads)
    assert.deepStrictEqual(open.waiting, [question])
    assert.isTrue(
      (yield* until(threads.watchWaiting(), (all) => all.length > 0)).some(
        ({ thread }) => thread.id === id,
      ),
    )

    const answers = yield* Effect.all(
      [
        threads.answer(id, question.requestId, main),
        threads.answer(id, question.requestId, main),
      ].map(Effect.exit),
      { concurrency: "unbounded" },
    )

    assert.lengthOf(answers.filter(Exit.isSuccess), 1)

    const { input } = yield* f.started
    assert.equal(input.message, answerMessage.message)

    const after = yield* f.transcript(
      id,
      (now) => statusIn(now) === "answered" && now.turns.length === 2,
      threads,
    )

    assert.deepStrictEqual(after.waiting, [])
    assert.deepStrictEqual(after.turns[1]?.context, answerMessage.context)
    assert.deepStrictEqual(after.queued, [])
  }),
)

it.live("steers an answer into the running Turn, and forgets it once the agent has it", () =>
  Effect.gen(function* () {
    const { f, id, turn, end } = yield* asked

    yield* f.threads.answer(id, question.requestId, main)
    assert.deepStrictEqual(f.steers, [{ threadId: id, message: answerMessage.message }])
    assert.equal(
      (yield* f.threads.answer(id, question.requestId, main).pipe(Effect.flip))._tag,
      "RequestNotWaiting",
    )

    yield* turn.emit(
      PartSet.make({ turnId: turn.turnId, index: 1, part: SteerPart.make(answerMessage) }),
    )
    yield* f.transcript(
      id,
      ({ turns, queued }) => turns[0]?.parts.length === 2 && queued.length === 0,
    )

    yield* end()
    const done = yield* f.transcript(id, ended)
    assert.deepStrictEqual(sentIn(done), ["Start"])
    assert.equal(statusIn(done), "answered")
  }),
)

it.live("starts the next Turn with an answer the running one never took in", () =>
  Effect.gen(function* () {
    const { f, id, end } = yield* asked
    yield* f.threads.answer(id, question.requestId, main)

    yield* end()

    const next = yield* f.started
    assert.equal(next.input.message, answerMessage.message)
    yield* end([], next)
    const done = yield* f.transcript(id, ({ turns }) => turns[1]?.ended?.ending._tag === "Done")
    assert.deepStrictEqual(sentIn(done), ["Start", answerMessage.message])
    assert.deepStrictEqual(done.queued, [])
  }),
)

it.live("starts the new harness once with an answer that was queued before the switch", () =>
  Effect.gen(function* () {
    const { f, id, end } = yield* asked
    yield* f.threads.answer(id, question.requestId, main)
    yield* f.threads.changeModel(id, { harness: "codex", model: null, effort: null })

    yield* end()

    const next = yield* f.started
    assert.equal(next.input.message, answerMessage.message)
    yield* end([], next)
    const done = yield* f.transcript(id, ({ turns }) => turns[1]?.ended?.ending._tag === "Done")
    assert.deepStrictEqual(sentIn(done), ["Start", answerMessage.message])
    assert.equal(done.turns[1]?.ranOn?.harness, "codex")
    assert.deepStrictEqual(done.queued, [])
  }),
)

it.live("queues an answer once when the host hands it back", () =>
  Effect.gen(function* () {
    const { f, id, end } = yield* asked
    yield* f.threads.answer(id, question.requestId, main)
    yield* f.threads.stop(id)

    yield* end([answerMessage])

    const stopped = yield* f.transcript(id, ended)
    assert.deepStrictEqual(
      stopped.queued.map(({ message }) => message),
      [answerMessage.message],
    )
  }),
)

it.live("doesn't bring back a canceled answer when the host hands it back late", () =>
  Effect.gen(function* () {
    const { f, id, end } = yield* asked
    yield* f.threads.answer(id, question.requestId, main)
    const { queued } = yield* f.transcript(id, (now) => now.queued.length === 1)
    yield* f.threads.cancelQueued(id, queued[0]?.id ?? "")

    yield* end([answerMessage])

    const after = yield* f.transcript(id, ended)
    assert.deepStrictEqual(after.queued, [])
    assert.deepStrictEqual(sentIn(after), ["Start"])
  }),
)

it.live(
  "takes messages while the Question is open, and dismisses it without telling the agent",
  () =>
    Effect.gen(function* () {
      const { f, id, end } = yield* asked
      yield* end()
      yield* f.transcript(id, ended)

      yield* sendTo(f.threads, id, { message: "Something else", images: [] })
      yield* f.started
      yield* f.threads.dismissQuestion(id, question.requestId)

      const after = yield* f.transcript(id, (now) => statusIn(now) === "dismissed")
      assert.deepStrictEqual(sentIn(after), ["Start", "Something else"])
      assert.deepStrictEqual(after.queued, [])
      assert.equal(
        (yield* f.threads.answer(id, question.requestId, main).pipe(Effect.flip))._tag,
        "RequestNotWaiting",
      )
    }),
)

it.live("won't dismiss a Question its Turn waits on", () =>
  Effect.gen(function* () {
    const { f, id, turn } = yield* asked
    const { async: _, ...fields } = question
    const held = QuestionPart.make({ ...fields, requestId: "question-2" })
    yield* turn.emit(PartSet.make({ turnId: turn.turnId, index: 1, part: held }))
    yield* f.transcript(id, ({ waiting }) => waiting.length === 2)

    assert.equal(
      (yield* f.threads.dismissQuestion(id, held.requestId).pipe(Effect.flip))._tag,
      "RequestNotWaiting",
    )
  }),
)

it.live("dismisses an open Question when the user settles the Thread", () =>
  Effect.gen(function* () {
    const { f, id, end } = yield* asked
    yield* end()
    yield* f.transcript(id, ended)

    yield* f.threads.settle(id, noneSettled)

    yield* f.transcript(id, (now) => statusIn(now) === "dismissed")
  }),
)
