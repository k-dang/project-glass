import { assert, it } from "@effect/vitest"
import {
  AllowRequest,
  DenyRequest,
  isRequestPart,
  isWaiting,
  PartSet,
  PermissionRequestPart,
  QuestionPart,
  RequestNotWaiting,
  TurnDone,
  TurnEnded,
  TurnCutOff,
  TurnStopped,
  type Transcript,
} from "@glass/contracts"
import { DateTime, Effect, Predicate } from "effect"
import { sendTo, threadServicesFixture } from "../test/threadServicesFixture"
import { until } from "../test/until"

const permission = PermissionRequestPart.make({
  requestId: "request-1",
  toolName: "Bash",
  inputSummary: "A tool request",
  input: "{}",
  status: "waiting",
  reason: null,
})

const question = QuestionPart.make({
  requestId: "question-1",
  status: "waiting",
  answers: null,
  questions: [
    {
      header: "Scope",
      question: "Which files?",
      detail: null,
      options: [{ label: "README", description: null }],
      multiSelect: false,
      freeText: true,
    },
  ],
})

type Fixture = Effect.Success<typeof threadServicesFixture>

const waitingOn = ({ turns }: Transcript) => turns.some(({ parts }) => parts.some(isWaiting))

const finish = Effect.fnUntraced(function* (f: Fixture, turn: Effect.Success<Fixture["started"]>) {
  yield* turn.emit(
    TurnEnded.make({
      turnId: turn.turnId,
      ended: { at: yield* DateTime.now, ending: TurnDone.make({}) },
    }),
  )
  yield* f.transcript(turn.threadId, ({ turns }) => Predicate.isNotNullish(turns[0]?.ended))
})

it.live("keeps a supplied request waiting, refuses messages, and forwards the user's answer", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const thread = yield* f.create()
    const turn = yield* f.started
    yield* turn.emit(PartSet.make({ turnId: turn.turnId, index: 0, part: permission }))

    const before = yield* f.transcript(thread.id, waitingOn)
    assert.isTrue(before.turns[0]?.parts.some(isWaiting))

    yield* until(f.threads.watchWaiting(), (waiting) =>
      waiting.some(({ thread: found }) => found.id === thread.id),
    )

    const more = { message: "More", images: [] }

    for (const send of [sendTo(f.threads, thread.id, more), f.threads.steer(thread.id, more)]) {
      const refused = yield* send.pipe(Effect.flip)

      assert.equal(refused._tag, "RequestWaiting")
    }

    assert.deepStrictEqual(before.queued, [])
    assert.deepStrictEqual((yield* f.transcript(thread.id, waitingOn)).turns, before.turns)

    const answer = DenyRequest.make({ reason: "Leave the checkout alone" })
    yield* f.threads.answer(thread.id, permission.requestId, answer)
    assert.deepStrictEqual(f.answers, [{ requestId: permission.requestId, answer }])

    yield* turn.emit(
      PartSet.make({
        turnId: turn.turnId,
        index: 0,
        part: PermissionRequestPart.make({
          ...permission,
          status: "denied",
          reason: answer.reason,
        }),
      }),
    )
    yield* until(
      f.threads.watchWaiting(),
      (waiting) => !waiting.some(({ thread: found }) => found.id === thread.id),
    )

    yield* f.failAnswers(new RequestNotWaiting())
    assert.equal(
      (yield* f.threads.answer(thread.id, permission.requestId, answer).pipe(Effect.flip))._tag,
      "RequestNotWaiting",
    )
  }),
)

it.live("expires a persisted request when business services restart", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const thread = yield* f.create()
    const turn = yield* f.started
    yield* turn.emit(PartSet.make({ turnId: turn.turnId, index: 0, part: permission }))
    yield* f.transcript(thread.id, waitingOn)

    const restarted = yield* f.restart

    const snapshot = yield* until(restarted.threads.transcript(thread.id))

    assert.ok(Predicate.isTagged(snapshot, "Snapshot"))
    assert.deepStrictEqual(snapshot.turns[0]?.ended?.ending, TurnCutOff.make({}))
    assert.equal(snapshot.turns[0]?.parts.find(isRequestPart)?.status, "expired")
    assert.deepStrictEqual(yield* until(restarted.threads.watchWaiting()), [])
    assert.equal(
      (yield* restarted.threads
        .answer(thread.id, permission.requestId, AllowRequest.make({}))
        .pipe(Effect.flip))._tag,
      "RequestNotWaiting",
    )
  }),
)

it.live("forwards Stop and waits for the host to expire its request before the next message", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const thread = yield* f.create()
    const turn = yield* f.started
    yield* turn.emit(PartSet.make({ turnId: turn.turnId, index: 0, part: question }))
    yield* f.transcript(thread.id, waitingOn)
    yield* f.threads.stop(thread.id)
    assert.deepStrictEqual(f.stops, [thread.id])
    assert.equal(
      (yield* sendTo(f.threads, thread.id, { message: "Too early", images: [] }).pipe(Effect.flip))
        ._tag,
      "RequestWaiting",
    )
    yield* turn.emit(
      PartSet.make({
        turnId: turn.turnId,
        index: 0,
        part: QuestionPart.make({ ...question, status: "expired" }),
      }),
    )
    yield* turn.emit(
      TurnEnded.make({
        turnId: turn.turnId,
        ended: { at: yield* DateTime.now, ending: TurnStopped.make({}) },
      }),
    )

    const stopped = yield* f.transcript(thread.id, ({ turns }) =>
      Predicate.isNotNullish(turns[0]?.ended),
    )

    assert.deepStrictEqual(stopped.turns[0]?.ended?.ending, TurnStopped.make({}))
    assert.equal(stopped.turns[0]?.parts.find(isRequestPart)?.status, "expired")

    yield* sendTo(f.threads, thread.id, { message: "Continue", images: [] })
    assert.equal((yield* f.started).input.message, "Continue")
  }),
)

it.live(
  "passes default and changed Permission modes to the host, and refuses pi one it lacks",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const thread = yield* f.create()
      const first = yield* f.started
      assert.equal(first.settings.permissionMode, "auto")
      yield* finish(f, first)
      yield* f.threads.changePermissionMode(thread.id, "acceptEdits")
      yield* sendTo(f.threads, thread.id, { message: "Next", images: [] })
      assert.equal((yield* f.started).settings.permissionMode, "acceptEdits")

      const pi = yield* f.create(null, "pi")
      const piFirst = yield* f.started
      assert.equal(piFirst.settings.permissionMode, "bypassPermissions")
      yield* finish(f, piFirst)

      const refused = yield* f.threads.changePermissionMode(pi.id, "auto").pipe(Effect.flip)
      assert.equal(refused.message, "pi doesn't offer that Permission mode.")

      yield* f.threads.changePermissionMode(pi.id, "default")
      yield* sendTo(f.threads, pi.id, { message: "Next", images: [] })
      assert.equal((yield* f.started).settings.permissionMode, "default")
    }),
)
