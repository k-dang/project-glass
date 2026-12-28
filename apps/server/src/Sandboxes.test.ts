import { assert, it } from "@effect/vitest"
import {
  ChangedFile,
  LineNote,
  FollowedRepository,
  PartSet,
  PermissionRequestPart,
  SandboxPlace,
  SandboxProviderInfo,
  type SandboxStatus,
  TextPart,
  TextPatch,
  type Transcript,
  type Turn,
  TurnCutOff,
  TurnDone,
  type TurnEnding,
  TurnEnded,
  TurnInterrupted,
  TurnStarted,
  TurnStopped,
} from "@glass/contracts"
import { DateTime, Deferred, Effect, Fiber, Option, Predicate, Stream } from "effect"
import { TestClock } from "effect/testing"
import { resolve } from "node:path"
import { sendTo, threadServicesFixture } from "../test/threadServicesFixture"
import { withWatchedClock } from "../test/deadlines"
import { HOST_PROTOCOL } from "./agentHost/protocol"
import { HOST_CONTROL_DEADLINE, HOST_DIDNT_ANSWER } from "./hostControl"
import { eventually } from "../test/eventually"
import { until } from "../test/until"
import { QUICK_RETRY_SPACING } from "./reconnecting"
import { SANDBOX_DEADLINES } from "./sandboxCalls"

type Fixture = Effect.Success<typeof threadServicesFixture>

const cloning = "Cloning the repository"

const sandbox = SandboxPlace.make({ providerId: "fake" })

const end = Effect.fnUntraced(function* (
  turn: Effect.Success<Fixture["started"]>,
  ending: TurnEnding = TurnDone.make({}),
) {
  yield* turn.emit(
    TurnEnded.make({ turnId: turn.turnId, ended: { at: yield* DateTime.now, ending } }),
  )
})

const settled =
  (count: number) =>
  ({ turns }: Transcript) =>
    turns.length === count && turns.every((turn) => turn.ended !== null)

const failedReason = ({ turns }: Transcript) => {
  const ending = turns.at(-1)?.ended?.ending

  return Predicate.isTagged(ending, "Failed") ? ending.reason : ending?._tag
}

const texts = (turn: Turn | undefined) =>
  turn?.parts.flatMap((part) => (Predicate.isTagged(part, "Text") ? [part.text] : [])) ?? []

const reply = (turn: Effect.Success<Fixture["started"]>, said: ReadonlyArray<string>, from = 0) =>
  Effect.forEach(said, (text, index) =>
    turn.emit(
      PartSet.make({ turnId: turn.turnId, index: from + index, part: TextPart.make({ text }) }),
    ),
  )

const waitingPermission = PermissionRequestPart.make({
  requestId: "request-1",
  toolName: "Bash",
  inputSummary: "A tool request",
  input: "{}",
  status: "waiting",
  reason: null,
})

const afterRetries = (f: Fixture, threadId: string, holds: (transcript: Transcript) => boolean) =>
  eventually(
    Effect.gen(function* () {
      yield* TestClock.adjust("1 second")
      const transcript = yield* f.transcript(threadId, ({ turns }) => turns.length > 0)
      assert.isTrue(holds(transcript))

      return transcript
    }),
  )

const say = (message: string) => ({ message, images: [] })

const createSandboxed = (f: Fixture) => f.create(null, "pi", sandbox)

const removed = (f: Fixture, threadId: string) =>
  eventually(Effect.sync(() => assert.include(f.sandboxes.events, `removed ${threadId}`)))

const savedSandbox = (f: Fixture, threadId: string) =>
  f.sql<{ readonly sandbox: string | null }>`
    SELECT sandbox FROM thread WHERE id = ${threadId}
  `.pipe(Effect.map(([row]) => row?.sandbox))

const failedRemovals = (threads: Fixture["threads"]) =>
  until(threads.watchFailedRemovals()).pipe(
    Effect.map((failed) => failed.map(({ thread, reason }) => ({ threadId: thread.id, reason }))),
  )

const refusedAsRemoved = (threads: Fixture["threads"], threadId: string) =>
  threads.unsent(threadId).pipe(
    Effect.flip,
    Effect.map(({ _tag }) => assert.equal(_tag, "ThreadNotFound")),
  )

it.live("shows each step of making a Sandbox, then runs the first message in it", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture

    assert.deepStrictEqual(f.sandboxProviders, [
      new SandboxProviderInfo({
        id: "fake",
        name: "Fake Sandboxes",
        harnesses: ["claude-code", "pi"],
      }),
    ])

    f.sandboxes.configure({ holdAt: "prepare" })
    const thread = yield* createSandboxed(f)
    assert.deepStrictEqual(thread.place, sandbox)

    yield* f.transcript(thread.id, ({ status }) => status === "Creating the Sandbox")
    f.sandboxes.configure({ holdAt: "setUp" })
    yield* f.transcript(thread.id, ({ status }) => status === cloning)
    f.sandboxes.configure({ holdAt: "startHost" })
    yield* f.transcript(thread.id, ({ status }) => status === "Starting the agent")
    f.sandboxes.configure({})

    const turn = yield* f.started
    assert.equal(turn.threadId, thread.id)
    yield* end(turn)

    const done = yield* f.transcript(thread.id, settled(1))
    assert.isNull(done.status)
    assert.deepStrictEqual(done.turns[0]?.ended?.ending, TurnDone.make({}))
  }),
)

it.live("makes each Sandbox before its branch is named, then renames its branch", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const named = yield* Deferred.make<void>()
    yield* f.takeBranches(["fix/greeting"])
    yield* f.suggestName(
      Deferred.await(named).pipe(
        Effect.as(Option.some({ title: "Fix the greeting", branch: "fix/greeting" })),
      ),
    )

    const first = yield* createSandboxed(f)
    const second = yield* createSandboxed(f)
    assert.match(first.name, /^agent\/[0-9a-f]{8}$/)
    yield* eventually(
      Effect.sync(() => assert.equal(f.sandboxes.branches.get(second.id), second.branch)),
    )
    yield* Deferred.succeed(named, undefined)

    yield* eventually(
      Effect.sync(() =>
        assert.sameMembers(
          [f.sandboxes.branches.get(first.id), f.sandboxes.branches.get(second.id)],
          ["fix/greeting-2", "fix/greeting-3"],
        ),
      ),
    )

    const listed = yield* until(f.threads.watch(), (threads) =>
      threads.every(({ branch }) => branch?.startsWith("fix/")),
    )

    assert.sameMembers(
      listed.map(({ branch }) => branch),
      ["fix/greeting-2", "fix/greeting-3"],
    )
    assert.deepStrictEqual(
      listed.map(({ name }) => name),
      ["Fix the greeting", "Fix the greeting"],
    )
  }),
)

it.live("offers a Sandbox only the Agent harnesses its provider runs", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    f.sandboxes.configure({ harnesses: ["pi"] })
    const { threads, sandboxProviders } = yield* f.restart

    assert.deepStrictEqual(sandboxProviders, [
      new SandboxProviderInfo({ id: "fake", name: "Fake Sandboxes", harnesses: ["pi"] }),
    ])

    const refused = yield* threads
      .create({
        checkout: {
          repository: new FollowedRepository({ owner: "glass-test", repo: "greeter" }),
          baseBranch: "main",
        },
        message: "Start",
        images: [],
        harness: "claude-code",
        model: null,
        effort: null,
        permissionMode: null,
        place: sandbox,
        localSkills: false,
      })
      .pipe(Effect.flip)

    assert.equal(refused.message, "This place doesn't run that Agent harness. Pick another.")
  }),
)

for (const [part, failAt] of [
  ["allocation", "allocate"],
  ["setup", "setUp"],
] as const)
  it.live(`deletes a Sandbox whose ${part} fails, failing the first message safely`, () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      f.sandboxes.configure({ failAt })
      const thread = yield* createSandboxed(f)

      const failed = yield* f.transcript(thread.id, settled(1))
      assert.equal(failedReason(failed), "Couldn't create the Sandbox. Try again.")
      assert.deepStrictEqual(f.sandboxes.events, [`allocated ${thread.id}`, `removed ${thread.id}`])
      assert.isNull(yield* savedSandbox(f, thread.id))
    }),
  )

it.live("saves a Sandbox before allocating it", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    f.sandboxes.configure({ holdAt: "allocate" })
    const thread = yield* createSandboxed(f)

    assert.equal(yield* f.sandboxes.reachedHold, "allocate")
    const saved = yield* savedSandbox(f, thread.id)
    assert.include(saved, `"Building"`)
    assert.include(saved, thread.id)

    f.sandboxes.configure({})
    yield* end(yield* f.started)
  }),
)

it.live("allocates no Sandbox it couldn't save", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    yield* f.sql`
      CREATE TRIGGER refuse_sandbox BEFORE UPDATE OF sandbox ON thread
      BEGIN SELECT RAISE(ABORT, 'disk full'); END
    `
    const thread = yield* createSandboxed(f)

    assert.equal(
      failedReason(yield* f.transcript(thread.id, settled(1))),
      "Couldn't save the Thread's Sandbox. Try again.",
    )
    assert.isEmpty(f.sandboxes.events)
  }),
)

it.effect("waits for a Sandbox being allocated before deleting it", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    f.sandboxes.configure({ holdAt: "allocate" })
    const thread = yield* createSandboxed(f)
    assert.equal(yield* f.sandboxes.reachedHold, "allocate")

    const removing = yield* Effect.forkChild(f.threads.remove(thread.id))
    yield* until(f.threads.watch(), (threads) => threads.length === 0)
    yield* TestClock.adjust(SANDBOX_DEADLINES.settleAfterCancel)
    assert.isEmpty(f.sandboxes.events)

    f.sandboxes.configure({})
    yield* Fiber.join(removing)
    assert.deepStrictEqual(f.sandboxes.events, [`allocated ${thread.id}`, `removed ${thread.id}`])
  }),
)

it.live("allocates and saves nothing when Glass quits while preparing a Sandbox", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    f.sandboxes.configure({ holdAt: "prepare" })
    const thread = yield* createSandboxed(f)
    assert.equal(yield* f.sandboxes.reachedHold, "prepare")

    yield* f.restart
    assert.isEmpty(f.sandboxes.events)
    assert.isNull(yield* savedSandbox(f, thread.id))
  }),
)

it.live(
  "refuses a Sandbox when there's no room, and makes one when the message is sent again",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      f.sandboxes.configure({ noCapacity: "Fake Sandboxes are full." })
      const thread = yield* createSandboxed(f)

      assert.equal(
        failedReason(yield* f.transcript(thread.id, settled(1))),
        "Fake Sandboxes are full. Try again in a little while.",
      )

      f.sandboxes.configure({})
      yield* sendTo(f.threads, thread.id, say("Try again"))
      yield* end(yield* f.started)
      assert.equal(failedReason(yield* f.transcript(thread.id, settled(2))), "Done")
    }),
)

it.live(
  "lists a Thread whose Sandbox can't be deleted yet as not removed, saying which login that needs",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const thread = yield* createSandboxed(f)
      yield* end(yield* f.started)
      yield* f.transcript(thread.id, settled(1))

      f.sandboxes.configure({ missingLogin: { login: "fake-cloud", fix: "fake-cloud login" } })
      const refused = yield* f.threads.remove(thread.id).pipe(Effect.flip)
      assert.equal(
        refused.message,
        "Fake Sandboxes needs your fake-cloud login. Run fake-cloud login, then try again.",
      )
      assert.notInclude(f.sandboxes.events, `removed ${thread.id}`)
      assert.deepStrictEqual(yield* failedRemovals(f.threads), [
        { threadId: thread.id, reason: refused.message },
      ])
      yield* refusedAsRemoved(f.threads, thread.id)

      f.sandboxes.configure({})
      yield* f.threads.remove(thread.id)
      assert.include(f.sandboxes.events, `removed ${thread.id}`)
      assert.isEmpty(yield* failedRemovals(f.threads))
    }),
)

it.live(
  "finishes removing a Thread when Glass next starts, after its Sandbox couldn't be deleted",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const thread = yield* createSandboxed(f)
      yield* end(yield* f.started)
      yield* f.transcript(thread.id, settled(1))

      f.sandboxes.configure({ missingLogin: { login: "fake-cloud", fix: "fake-cloud login" } })
      yield* f.threads.remove(thread.id).pipe(Effect.flip)

      f.sandboxes.configure({})
      const { threads } = yield* f.restart
      yield* removed(f, thread.id)
      yield* eventually(
        f.sql`SELECT id FROM thread WHERE id = ${thread.id}`.pipe(
          Effect.map((rows) => assert.isEmpty(rows)),
        ),
      )
      yield* refusedAsRemoved(threads, thread.id)
      assert.isEmpty(yield* until(threads.watch()))
    }),
)

it.live("ends a Sandbox's agent host before deleting the Sandbox", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const thread = yield* createSandboxed(f)
    yield* end(yield* f.started)
    yield* f.transcript(thread.id, settled(1))

    yield* f.threads.remove(thread.id)
    assert.deepStrictEqual(f.sandboxes.events, [
      `allocated ${thread.id}`,
      `ended ${thread.id}`,
      `removed ${thread.id}`,
    ])
  }),
)

it.live("deletes a Sandbox still being made when its Thread is removed", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    f.sandboxes.configure({ holdAt: "setUp" })
    const thread = yield* createSandboxed(f)
    yield* f.transcript(thread.id, ({ status }) => status === cloning)

    yield* f.threads.remove(thread.id)
    assert.deepStrictEqual(f.sandboxes.events, [`allocated ${thread.id}`, `removed ${thread.id}`])
  }),
)

it.live("shows no changes or files for a Sandbox still being made, without waiting on it", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    f.sandboxes.configure({ holdAt: "setUp" })
    const thread = yield* createSandboxed(f)
    yield* f.transcript(thread.id, ({ status }) => status === cloning)

    assert.isEmpty((yield* f.threads.changes(thread.id)).files)
    assert.isEmpty(yield* f.threads.searchFiles(thread.id, ""))
    assert.deepStrictEqual(yield* f.threads.keptBecause(thread.id), Option.none())
    assert.isEmpty(f.changesAsked)

    f.sandboxes.configure({})
    yield* end(yield* f.started)
    yield* f.transcript(thread.id, settled(1))
    yield* f.threads.changes(thread.id)
    assert.lengthOf(f.changesAsked, 1)
  }),
)

it.live("deletes a Sandbox still being made when Glass quits, and makes a new one after", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    f.sandboxes.configure({ holdAt: "setUp" })
    const thread = yield* createSandboxed(f)
    yield* f.transcript(thread.id, ({ status }) => status === cloning)

    const { threads } = yield* f.restart
    yield* removed(f, thread.id)

    f.sandboxes.configure({})
    yield* sendTo(threads, thread.id, say("Again"))
    const again = yield* f.started
    assert.equal(again.input.message, "Again")
    yield* end(again)
    assert.equal(failedReason(yield* f.transcript(thread.id, settled(2), threads)), "Done")
  }),
)

it.live("stops one background task of a Thread's agent in its Sandbox, after its Turn ended", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const thread = yield* createSandboxed(f)
    yield* end(yield* f.started)
    yield* f.transcript(thread.id, settled(1))

    yield* f.threads.stopBackgroundTask(thread.id, "task-1")

    assert.deepStrictEqual(f.taskStops, [{ threadId: thread.id, taskId: "task-1" }])
  }),
)

it.live("Steers and stops a Thread's Turns in its Sandbox, and shows its changes there", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const thread = yield* createSandboxed(f)
    const turn = yield* f.started

    yield* f.threads.steer(thread.id, say("Change course"))
    assert.deepStrictEqual(f.steers, [{ threadId: thread.id, message: "Change course" }])

    yield* f.threads.stop(thread.id)
    assert.deepStrictEqual(f.stops, [thread.id])
    yield* end(turn, TurnStopped.make({}))
    yield* f.transcript(thread.id, settled(1))

    const notes = new ChangedFile({
      path: "notes.txt",
      previousPath: null,
      changeType: "added",
      additions: 1,
      deletions: 0,
      patch: TextPatch.make({ hunks: "@@ -0,0 +1 @@\n+hi" }),
    })

    yield* f.setChanges({ files: [notes], uncommitted: true })
    assert.deepStrictEqual((yield* f.threads.changes(thread.id)).files, [notes])
    assert.deepStrictEqual(f.changesAsked, [
      { folder: resolve("greeter"), baseRef: "refs/remotes/origin/main" },
    ])
  }),
)

it.live("keeps a Sandbox Thread from removal for uncommitted work in its Sandbox", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const thread = yield* createSandboxed(f)
    yield* end(yield* f.started)
    yield* f.transcript(thread.id, settled(1))

    assert.deepStrictEqual(yield* f.threads.keptBecause(thread.id), Option.none())

    yield* f.setChanges({ files: [], uncommitted: true })
    assert.deepStrictEqual(
      yield* f.threads.keptBecause(thread.id),
      Option.some("uncommittedChanges"),
    )

    yield* f.sandboxes.stopHost(thread.id)
    assert.deepStrictEqual(yield* f.threads.keptBecause(thread.id), Option.some("unchecked"))
  }),
)

it.live("saves nothing a Sandbox's agent host journals for another Thread", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const local = yield* f.create(null, "pi")
    const localTurn = yield* f.started
    yield* reply(localTurn, ["Working"])
    const before = yield* f.transcript(local.id, ({ turns }) => texts(turns[0]).length === 1)

    const sandboxed = yield* createSandboxed(f)
    const sandboxTurn = yield* f.started
    const journal = yield* f.sandboxes.journal(sandboxed.id)
    const at = yield* DateTime.now

    yield* Effect.forEach(
      [
        TurnStarted.make({
          turnId: "forged",
          message: "Injected",
          images: [],
          context: null,
          feedback: [],
          sentAt: at,
        }),
        PartSet.make({ turnId: localTurn.turnId, index: 1, part: waitingPermission }),
        {
          ...TurnEnded.make({ turnId: localTurn.turnId, ended: { at, ending: TurnDone.make({}) } }),
          steersNotTakenIn: [{ message: "Injected", images: [], context: null }],
        },
      ],
      (event) => journal.append(local.id, event),
    )
    yield* end(sandboxTurn)
    yield* f.transcript(sandboxed.id, settled(1))

    assert.deepStrictEqual(yield* f.transcript(local.id, ({ turns }) => turns.length > 0), before)
  }),
)

const sandboxOf = (threads: Fixture["threads"], threadId: string) =>
  threads.watch().pipe(
    Stream.map((listed) => listed.find(({ id }) => id === threadId)?.sandbox ?? null),
    Stream.filter((status): status is SandboxStatus => status !== null),
  )

it.live(
  "makes a Thread read-only once its Sandbox is deleted, and removes it without a warning",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const thread = yield* createSandboxed(f)
      yield* end(yield* f.started)
      yield* f.transcript(thread.id, settled(1))

      yield* f.sandboxes.reclaim(thread.id)
      const relaunched = yield* f.restart
      yield* until(sandboxOf(relaunched.threads, thread.id), ({ reach }) => reach === "deleted")

      const refused = yield* sendTo(relaunched.threads, thread.id, say("Still there?")).pipe(
        Effect.flip,
      )

      assert.equal(
        refused.message,
        "This Thread's Sandbox was deleted, so it can't take messages. Its transcript stays until you settle it and remove the Settled Threads.",
      )

      const { threads } = yield* f.restart

      const [listed] = yield* until(threads.watch())

      assert.equal(listed?.sandbox?.reach, "deleted")
      assert.equal(failedReason(yield* f.transcript(thread.id, settled(1), threads)), "Done")
      assert.deepStrictEqual(yield* threads.keptBecause(thread.id), Option.none())

      yield* threads.remove(thread.id)
      assert.deepStrictEqual(yield* until(threads.watch()), [])
    }),
)

it.effect(
  "extends a Sandbox ahead of expiry up to its cap, then makes its Thread read-only once it expires",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      f.sandboxes.configure({ extensionMillis: 1000, maxLifetimeMillis: 3000 })
      const thread = yield* createSandboxed(f)
      yield* end(yield* f.started)

      const note = new LineNote({
        id: "note",
        path: "notes.txt",
        side: "new",
        start: 1,
        end: 1,
        code: "hi",
        changesId: "read",
        text: "Say hello",
      })

      yield* f.threads.saveFeedbackNote(thread.id, note)

      for (const expiry of [1000, 1500, 2000, 2500, 3000]) {
        yield* until(
          sandboxOf(f.threads, thread.id),
          ({ expiresAt }) => expiresAt !== null && DateTime.toEpochMillis(expiresAt) === expiry,
          `Sandbox expiry at ${expiry}`,
        )
        yield* TestClock.adjust(500)
      }

      const expired = yield* eventually(
        Effect.gen(function* () {
          yield* TestClock.adjust(500)

          const status = yield* until(sandboxOf(f.threads, thread.id))

          assert.equal(status.reach, "expired")

          return status
        }),
      )

      assert.equal(expired.expiresAt && DateTime.toEpochMillis(expired.expiresAt), 3000)

      const refused = yield* sendTo(f.threads, thread.id, say("Still there?")).pipe(Effect.flip)

      assert.equal(
        refused.message,
        "This Thread's Sandbox expired, so it can't take messages. Its transcript stays until you settle it and remove the Settled Threads.",
      )
      assert.deepStrictEqual(yield* f.threads.feedbackNotes(thread.id), [note])
    }),
)

it.effect("keeps a Thread's Sandbox gone, though its host still answers", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const thread = yield* createSandboxed(f)
    yield* end(yield* f.started)
    yield* f.transcript(thread.id, settled(1))

    f.sandboxes.setGone(thread.id, true)
    yield* TestClock.adjust("1 day")
    yield* until(sandboxOf(f.threads, thread.id), ({ reach }) => reach === "deleted")

    f.sandboxes.setGone(thread.id, false)
    const relaunched = yield* f.restart

    const status = yield* until(sandboxOf(relaunched.threads, thread.id))

    assert.equal(status.reach, "deleted")

    const refused = yield* sendTo(relaunched.threads, thread.id, say("Still there?")).pipe(
      Effect.flip,
    )

    assert.include(refused.message, "deleted")
  }),
)

it.effect(
  "follows a Sandbox's host again after a dropped connection, missing and repeating nothing",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const thread = yield* createSandboxed(f)
      const turn = yield* f.started
      yield* reply(turn, ["one"])
      yield* f.transcript(thread.id, ({ turns }) => texts(turns[0]).length === 1)

      yield* f.sandboxes.dropConnections(thread.id)
      yield* reply(turn, ["two"], 1)
      yield* end(turn)

      const [done] = (yield* afterRetries(f, thread.id, settled(1))).turns
      assert.deepStrictEqual(texts(done), ["one", "two"])
      assert.deepStrictEqual(done?.ended?.ending, TurnDone.make({}))
    }),
)

it.effect(
  "cuts off a Sandbox's running Turn when its host restarts, keeping its transcript, then follows the new host from its start",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const thread = yield* createSandboxed(f)
      const said = ["one", "two", "three", "four", "five"]
      const first = yield* f.started
      yield* reply(first, said)
      yield* first.emit(
        PartSet.make({ turnId: first.turnId, index: said.length, part: waitingPermission }),
      )
      yield* f.transcript(thread.id, ({ turns }) => turns[0]?.parts.length === said.length + 1)

      yield* f.sandboxes.restartHost(thread.id)

      const [cutOff] = (yield* afterRetries(f, thread.id, ({ turns }) => turns[0]?.ended !== null))
        .turns

      assert.deepStrictEqual(cutOff?.ended?.ending, TurnCutOff.make({}))
      assert.deepStrictEqual(texts(cutOff), said)

      yield* sendTo(f.threads, thread.id, say("Again"))
      const second = yield* f.started
      yield* reply(second, ["six"])
      yield* end(second)

      const [, done] = (yield* f.transcript(thread.id, settled(2))).turns
      assert.deepStrictEqual(texts(done), ["six"])
    }),
)

for (const [spoken, kind] of [
  ["a later protocol", { kind: "versioned", protocol: HOST_PROTOCOL + 1 }],
  ["no protocol", { kind: "unversioned" }],
] as const)
  it.effect(
    `replaces a Sandbox's host that speaks ${spoken}, cutting off its Turn, then runs the next message on the new host`,
    () =>
      Effect.gen(function* () {
        const f = yield* threadServicesFixture
        const thread = yield* createSandboxed(f)
        yield* reply(yield* f.started, ["one"])
        yield* f.transcript(thread.id, ({ turns }) => texts(turns[0]).length === 1)

        f.sandboxes.configure({ holdAt: "startHost" })
        yield* f.sandboxes.restartHost(thread.id, kind)
        yield* afterRetries(f, thread.id, ({ status }) => status === "Updating the agent")
        f.sandboxes.configure({})

        const [cutOff] = (yield* afterRetries(
          f,
          thread.id,
          ({ turns }) => turns[0]?.ended !== null,
        )).turns

        assert.deepStrictEqual(cutOff?.ended?.ending, TurnCutOff.make({}))
        assert.deepStrictEqual(texts(cutOff), ["one"])
        assert.isNull((yield* f.transcript(thread.id, () => true)).status)

        yield* sendTo(f.threads, thread.id, say("Still there?"))
        yield* end(yield* f.started)
        assert.equal(failedReason(yield* f.transcript(thread.id, settled(2))), "Done")
      }),
  )

const failedReplacement = Effect.fnUntraced(function* (
  f: Fixture,
  retryWaitSet: Effect.Effect<void>,
) {
  const thread = yield* createSandboxed(f)
  yield* end(yield* f.started)
  yield* f.transcript(thread.id, settled(1))

  f.sandboxes.configure({ failAt: "startHost" })
  yield* f.sandboxes.restartHost(thread.id, { kind: "versioned", protocol: HOST_PROTOCOL + 1 })
  yield* retryWaitSet

  yield* sendTo(f.threads, thread.id, say("Still there?"))
  assert.equal(
    failedReason(yield* f.transcript(thread.id, settled(2))),
    "Couldn't start the agent in the Sandbox. Try again.",
  )
  yield* eventually(Effect.sync(() => assert.include(f.sandboxes.events, `ended ${thread.id}`)))
  f.sandboxes.configure({})

  return thread
})

it.effect(
  "says why a Sandbox's host from another version of Glass couldn't be replaced, then replaces it for the next message though that host has ended",
  () =>
    withWatchedClock(QUICK_RETRY_SPACING, (retryWaitSet) =>
      Effect.gen(function* () {
        const f = yield* threadServicesFixture
        const thread = yield* failedReplacement(f, retryWaitSet)

        yield* sendTo(f.threads, thread.id, say("Back?"))
        yield* end(yield* f.started)
        assert.equal(failedReason(yield* f.transcript(thread.id, settled(3))), "Done")
      }),
    ),
)

it.effect(
  "replaces a Sandbox's host after Glass relaunches, when the replacement failed before it quit",
  () =>
    withWatchedClock(QUICK_RETRY_SPACING, (retryWaitSet) =>
      Effect.gen(function* () {
        const f = yield* threadServicesFixture
        const thread = yield* failedReplacement(f, retryWaitSet)

        const { threads } = yield* f.restart
        yield* sendTo(threads, thread.id, say("Back?"))
        yield* end(yield* f.started)
        assert.equal(failedReason(yield* f.transcript(thread.id, settled(3), threads)), "Done")
      }),
    ),
)

it.effect("runs a message sent after Glass relaunches on its Sandbox's replacement host", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const thread = yield* createSandboxed(f)
    yield* end(yield* f.started)
    yield* f.transcript(thread.id, settled(1))

    yield* f.sandboxes.restartHost(thread.id)
    const { threads } = yield* f.restart
    yield* sendTo(threads, thread.id, say("Again"))
    yield* end(yield* f.started)

    assert.equal(failedReason(yield* f.transcript(thread.id, settled(2), threads)), "Done")
  }),
)

const sendingHeld = Effect.fnUntraced(function* (f: Fixture) {
  const thread = yield* f.create(null, "pi", sandbox, true)
  yield* end(yield* f.started)
  yield* f.transcript(thread.id, settled(1))

  const reading = yield* f.holdLocalSkills
  yield* sendTo(f.threads, thread.id, say("Again"))
  yield* reading.reached

  return { thread, release: reading.release }
})

it.effect("a stopped delivery can outlive the next Turn and still delay removal", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const { thread, release } = yield* sendingHeld(f)
    yield* f.threads.stop(thread.id)

    const next = yield* f.holdLocalSkills
    yield* sendTo(f.threads, thread.id, say("Next"))
    yield* next.reached
    yield* next.release
    const turn = yield* f.started
    assert.equal(turn.input.message, "Next")
    yield* end(turn)
    yield* f.transcript(thread.id, settled(3))

    yield* withWatchedClock(HOST_CONTROL_DEADLINE, (deadlineSet) =>
      Effect.gen(function* () {
        const removal = yield* Effect.forkChild(Effect.flip(f.threads.remove(thread.id)))
        yield* deadlineSet
        yield* TestClock.adjust(HOST_CONTROL_DEADLINE)
        assert.equal((yield* Fiber.join(removal)).message, HOST_DIDNT_ANSWER)
      }),
    )

    yield* release
    yield* f.setChanges({ files: [], uncommitted: true })
    assert.equal(
      yield* f.threads.removeIf(thread.id, Effect.succeed(true), false),
      "uncommittedChanges",
    )
    yield* sendTo(f.threads, thread.id, say("Keep going"))
    assert.equal((yield* f.started).input.message, "Keep going")
  }),
)

it.effect(
  "interrupts a Sandbox Thread's message that Glass quit while sending, once Glass relaunches",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const { thread } = yield* sendingHeld(f)

      const { threads } = yield* f.restart
      const [, interrupted] = (yield* f.transcript(thread.id, settled(2), threads)).turns

      assert.deepStrictEqual(interrupted?.ended?.ending, TurnInterrupted.make({}))
    }),
)

it.effect(
  "fails a message Glass was still sending when its Sandbox got a new agent host, without cutting it off",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const { thread, release } = yield* sendingHeld(f)

      yield* f.sandboxes.restartHost(thread.id)
      yield* eventually(
        Effect.gen(function* () {
          yield* TestClock.adjust("1 second")
          assert.isAbove(f.sandboxes.connections(thread.id), 0)
        }),
      )
      yield* f.threads.reachSandbox(thread.id)
      yield* release

      assert.equal(
        failedReason(yield* f.transcript(thread.id, settled(2))),
        "Glass lost the process that runs Threads. Try again.",
      )
    }),
)

it.effect(
  "fails a message whose delivery was waiting on the agent host when its Sandbox got a new one",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      yield* f.holdStart
      const thread = yield* createSandboxed(f)
      yield* eventually(Effect.sync(() => assert.deepStrictEqual(f.starts, [thread.id])))

      yield* f.sandboxes.restartHost(thread.id)

      assert.equal(
        failedReason(yield* afterRetries(f, thread.id, settled(1))),
        "Glass lost the process that runs Threads. Try again.",
      )
    }),
)

it.effect(
  "cuts off a Turn its Sandbox's agent host ran, when the host changed while Glass was closed",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const thread = yield* createSandboxed(f)
      yield* reply(yield* f.started, ["one"])
      yield* f.transcript(thread.id, ({ turns }) => texts(turns[0]).length === 1)

      const { threads } = yield* f.restartAfter(f.sandboxes.restartHost(thread.id))
      const [cutOff] = (yield* f.transcript(thread.id, settled(1), threads)).turns

      assert.deepStrictEqual(cutOff?.ended?.ending, TurnCutOff.make({}))
      assert.deepStrictEqual(texts(cutOff), ["one"])
    }),
)

it.effect(
  "cuts off a Turn its Sandbox's agent host accepted when the host changed before Glass heard back",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const thread = yield* createSandboxed(f)
      yield* end(yield* f.started)
      yield* f.transcript(thread.id, settled(1))

      yield* f.holdAcceptance
      yield* sendTo(f.threads, thread.id, say("Again"))
      yield* f.started

      yield* f.sandboxes.restartHost(thread.id)
      const [, cutOff] = (yield* afterRetries(f, thread.id, settled(2))).turns

      assert.deepStrictEqual(cutOff?.ended?.ending, TurnCutOff.make({}))
    }),
)

it.effect(
  "cuts off a Turn its Sandbox's agent host accepted when Glass quit before hearing back and the host changed",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const thread = yield* createSandboxed(f)
      yield* end(yield* f.started)
      yield* f.transcript(thread.id, settled(1))

      yield* f.holdAcceptance
      yield* sendTo(f.threads, thread.id, say("Again"))
      yield* f.started

      const { threads } = yield* f.restartAfter(f.sandboxes.restartHost(thread.id))
      const [, cutOff] = (yield* f.transcript(thread.id, settled(2), threads)).turns

      assert.deepStrictEqual(cutOff?.ended?.ending, TurnCutOff.make({}))
    }),
)

const tookTooLong = (action: string) =>
  `Fake Sandboxes didn't answer in time, so Glass couldn't ${action}. Try again.`

const abandoned = (f: Fixture, call: string) =>
  eventually(Effect.sync(() => assert.include(f.sandboxes.events, `abandoned ${call}`)))

it.effect(
  "fails the first message when a new Sandbox's address never comes, deleting the half-built Sandbox",
  () =>
    withWatchedClock(SANDBOX_DEADLINES.hostAnswers, (deadlineSet) =>
      Effect.gen(function* () {
        const f = yield* threadServicesFixture
        f.sandboxes.configure({ stall: "target" })
        const thread = yield* createSandboxed(f)

        yield* deadlineSet
        yield* TestClock.adjust(SANDBOX_DEADLINES.hostAnswers)
        yield* abandoned(f, "target")

        f.sandboxes.configure({})
        assert.equal(
          failedReason(yield* f.transcript(thread.id, settled(1))),
          "The agent in the Sandbox didn't start. Try again.",
        )
        yield* removed(f, thread.id)

        yield* sendTo(f.threads, thread.id, say("Again"))
        yield* end(yield* f.started)
        assert.equal(failedReason(yield* f.transcript(thread.id, settled(2))), "Done")
      }),
    ),
)

it.effect(
  "keeps a Thread whose Sandbox provider never finishes deleting it, so removing it again can finish",
  () =>
    withWatchedClock(SANDBOX_DEADLINES.remove, (deadlineSet) =>
      Effect.gen(function* () {
        const f = yield* threadServicesFixture
        const thread = yield* createSandboxed(f)
        yield* end(yield* f.started)
        yield* f.transcript(thread.id, settled(1))

        f.sandboxes.configure({ stall: "remove" })

        const removing = yield* Effect.forkChild(f.threads.remove(thread.id).pipe(Effect.flip))

        yield* deadlineSet
        yield* TestClock.adjust(SANDBOX_DEADLINES.remove)
        assert.equal((yield* Fiber.join(removing)).message, tookTooLong("delete the Sandbox"))
        assert.include(f.sandboxes.events, "abandoned remove")
        assert.notInclude(f.sandboxes.events, `removed ${thread.id}`)
        yield* refusedAsRemoved(f.threads, thread.id)

        f.sandboxes.configure({})
        yield* f.threads.remove(thread.id)
        assert.include(f.sandboxes.events, `removed ${thread.id}`)
      }),
    ),
)

it.effect(
  "deletes a half-built Sandbox whose deletion timed out before making another for the next message",
  () =>
    withWatchedClock(SANDBOX_DEADLINES.remove, (deadlineSet) =>
      Effect.gen(function* () {
        const f = yield* threadServicesFixture
        f.sandboxes.configure({ failAt: "allocate", stall: "remove" })
        const thread = yield* createSandboxed(f)

        yield* deadlineSet
        yield* TestClock.adjust(SANDBOX_DEADLINES.remove)
        yield* f.transcript(thread.id, settled(1))
        assert.include(f.sandboxes.events, "abandoned remove")
        assert.notInclude(f.sandboxes.events, `removed ${thread.id}`)

        f.sandboxes.configure({})
        yield* sendTo(f.threads, thread.id, say("Again"))
        yield* end(yield* f.started)
        assert.equal(failedReason(yield* f.transcript(thread.id, settled(2))), "Done")
        assert.include(f.sandboxes.events, `removed ${thread.id}`)
      }),
    ),
)

it.effect(
  "gives up a Sandbox renewal its provider never answers, and renews it on a later try",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      f.sandboxes.configure({ stall: "extend" })
      const thread = yield* createSandboxed(f)
      yield* end(yield* f.started)
      yield* f.transcript(thread.id, settled(1))

      yield* eventually(
        Effect.gen(function* () {
          yield* TestClock.adjust("1 second")
          assert.include(f.sandboxes.events, "abandoned extend")
        }),
      )

      f.sandboxes.configure({})

      const renewed = yield* eventually(
        Effect.gen(function* () {
          yield* TestClock.adjust("1 second")

          return yield* until(sandboxOf(f.threads, thread.id)).pipe(
            Effect.filterOrFail(({ expiresAt }) => expiresAt !== null),
          )
        }),
      )

      assert.equal(renewed.reach, "reachable")
    }),
)
