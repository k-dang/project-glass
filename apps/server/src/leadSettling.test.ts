import { assert, it } from "@effect/vitest"
import { listValues, type Turn } from "@glass/contracts"
import { Deferred, Effect, Exit, Fiber, Predicate, Ref, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { leadPullRequestFor } from "../test/threadWithPullRequest"
import { needsYouWhen } from "../test/needsYouWhen"
import { settledWhen, watchWorkingIds } from "../test/standings"
import {
  askingUserAbout,
  callsFrom,
  createdBy,
  cutOffIn,
  type Fixture,
  glassCall,
  holding,
  lastSettled,
  leadWithAThread,
  settled,
  thisDevice,
  threadsFixture,
} from "../test/threadsFixture"
import {
  newLead,
  newThread,
  noneSettled,
  SqlStepGate,
  threadServicesFixture,
} from "../test/threadServicesFixture"
import { asks } from "../test/asks"
import { REFUSED_MESSAGE } from "../test/scriptedAdapter"
import { until } from "../test/until"

const allEnded = (turns: ReadonlyArray<Turn>) =>
  turns.length > 0 && turns.every(({ ended }) => ended !== null)

const leadThreadItems = (client: Fixture["client"], count: number) =>
  needsYouWhen(client, (items) => items.filter(Predicate.isTagged("LeadQuestion")).length === count)

const busyLead = Effect.gen(function* () {
  const f = yield* threadsFixture
  const lead = yield* f.startLead("The greeting.")
  const fromLead = callsFrom(f, lead.id)
  yield* fromLead(glassCall("schedule", { note: "Look again", when: { in: "2 hours" } }))

  const thread = createdBy(yield* fromLead(glassCall("create_thread", thisDevice("hold:thread"))))
  yield* fromLead(askingUserAbout(thread.id, asks("Pick a greeting")))

  const other = yield* f.start("hold:other")
  yield* f.send(lead.id, "hold:lead")
  yield* Effect.forEach([lead, thread, other], ({ id }) => f.transcript(id, holding))

  return { f, lead, thread, other }
})

it.live(
  "settles a Lead with the Threads it started, wakes it for nothing, and brings back only the Lead",
  () =>
    Effect.gen(function* () {
      const { f, lead, thread, other } = yield* busyLead
      yield* leadThreadItems(f.client, 1)

      yield* f.client.SettleThread({ threadId: lead.id })
      const ids = yield* settledWhen(f.client, (all) => all.length === 2)
      const [stopped] = yield* f.transcript(thread.id, settled(1))
      const before = yield* f.transcript(lead.id, allEnded)

      assert.sameMembers([...ids], [lead.id, thread.id])
      assert.strictEqual(stopped?.ended?.ending._tag, "Stopped")
      assert.strictEqual(before.at(-1)?.ended?.ending._tag, "Stopped")
      assert.isTrue(holding(yield* f.transcript(other.id, holding)))
      yield* until(f.client.WatchSchedules(), (schedules) => schedules.length === 0)
      yield* leadThreadItems(f.client, 0)

      const relaunched = yield* f.restart
      yield* settledWhen(relaunched, (all) => all.length === 2)
      yield* leadThreadItems(relaunched, 0)

      yield* relaunched.SendMessage({
        messageId: randomUUID(),
        threadId: lead.id,
        message: "Go on",
        images: [],
        feedback: [],
      })
      const after = yield* f.transcript(lead.id, lastSettled("Go on"), relaunched)

      assert.lengthOf(after, before.length + 1)
      assert.deepStrictEqual(yield* settledWhen(relaunched, (all) => all.length === 1), [thread.id])
      yield* leadThreadItems(relaunched, 1)
    }),
)

it.live("tells a Lead that it was settled, in the first message that reaches it afterwards", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const lead = yield* f.startLead("The greeting.")
    yield* f.send(lead.id, "Before")
    yield* f.transcript(lead.id, lastSettled("Before"))

    yield* f.client.SettleThread({ threadId: lead.id })
    yield* f.send(lead.id, "Go on")
    yield* f.transcript(lead.id, lastSettled("Go on"))
    yield* f.send(lead.id, "Thanks")
    const turns = yield* f.transcript(lead.id, lastSettled("Thanks"))

    assert.deepStrictEqual(
      turns
        .filter(({ parts }) => JSON.stringify(parts).includes("The user settled you"))
        .map(({ message }) => message),
      ["Go on"],
    )
  }),
)

it.live.each([
  ["is refused before it reaches the agent", REFUSED_MESSAGE],
  ["fails on the agent host", "fail:pi exited"],
] as const)("tells a Lead again that it was settled when the first message %s", ([, message]) =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const lead = yield* f.startLead("The greeting.")
    yield* f.client.SettleThread({ threadId: lead.id })

    yield* f.send(lead.id, message)
    const [failed] = yield* f.transcript(lead.id, settled(1))
    assert.equal(failed?.ended?.ending._tag, "Failed")

    yield* f.send(lead.id, "Go on")
    const [, next] = yield* f.transcript(lead.id, settled(2))
    assert.include(JSON.stringify(next?.parts), "The user settled you")
  }),
)

it.live("finishes stopping a Lead and its Threads that Glass had only saved as Settled", () =>
  Effect.gen(function* () {
    const { f, lead, thread, other } = yield* busyLead
    const side = yield* f.client.OpenSideChat({ threadId: lead.id })
    yield* f.send(side.id, "hold:side")
    yield* f.transcript(side.id, holding)
    yield* f.quit

    const database = new DatabaseSync(join(f.home, ".project-glass", "glass.db"))
    database
      .prepare("UPDATE thread SET settled_at = ? WHERE id IN (?, ?)")
      .run(new Date().toISOString(), lead.id, thread.id)
    database.close()

    const relaunched = yield* f.restart
    const ids = yield* settledWhen(relaunched, (all) => all.length === 2)
    const turns = yield* f.transcript(lead.id, allEnded, relaunched)

    assert.sameMembers([...ids], [lead.id, thread.id])
    assert.isUndefined(cutOffIn(turns.at(-1)))
    yield* f.transcript(side.id, allEnded, relaunched)
    assert.deepStrictEqual(yield* until(watchWorkingIds(relaunched)), [other.id])
  }),
)

it.live("a merged PR of a Settled Lead's Thread doesn't wake the Lead", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
    const lead = yield* f.startLead("The greeting.")
    const fromLead = callsFrom(f, lead.id)
    const { pullRequest } = yield* leadPullRequestFor(f, fromLead, 7)
    yield* f.client.SettleThread({ threadId: lead.id })
    const before = yield* f.transcript(lead.id, allEnded)

    pullRequest.edit({ state: "MERGED" })
    yield* f.client.ListPullRequests()
    yield* until(f.client.WatchThreadPullRequests().pipe(listValues), (listed) =>
      listed.some(({ state }) => Predicate.isTagged(state, "Merged")),
    )
    assert.include(yield* settledWhen(f.client, () => true), lead.id)

    yield* f.send(lead.id, "Go on")
    assert.lengthOf(yield* f.transcript(lead.id, lastSettled("Go on")), before.length + 1)
  }),
)

it.live("doesn't let a Thread's message bring back its Settled Lead", () =>
  Effect.gen(function* () {
    const { f, lead, thread } = yield* leadWithAThread()
    yield* f.client.SettleThread({ threadId: lead.id })

    const { status, text } = yield* callsFrom(
      f,
      thread.id,
    )(glassCall("send_thread_message", { threadId: lead.id, message: "I opened the PR" }))

    assert.strictEqual(status, "failed")
    assert.include(text, "only they can bring it back")
    assert.include(yield* settledWhen(f.client, () => true), lead.id)
  }),
)

it.live("keeps a Settled Lead's Threads out of Needs you while its side chat works", () =>
  Effect.gen(function* () {
    const { f, lead } = yield* busyLead
    yield* f.client.SettleThread({ threadId: lead.id })
    const side = yield* f.client.OpenSideChat({ threadId: lead.id })
    yield* f.send(side.id, "hold:side")
    yield* f.transcript(side.id, holding)
    yield* settledWhen(f.client, (all) => !all.includes(lead.id))

    yield* leadThreadItems(f.client, 0)
  }),
)

const servicesWithALead = Effect.gen(function* () {
  const f = yield* threadServicesFixture
  const lead = yield* f.threads.createLead(newLead)

  const start = (input: Partial<ReturnType<typeof newThread>> = {}) =>
    f.threads.createFrom({ threadId: lead.id }, { ...newThread("Start"), ...input })

  const settledAt = f.sql<{ readonly id: string; readonly at: string | null }>`
    SELECT id, settled_at AS at FROM thread
  `.pipe(Effect.map((rows) => new Map(rows.map(({ id, at }) => [id, at]))))

  return { f, lead, start, settledAt }
})

it.live("lets the Global chat's message bring back a Settled Lead, but no Outside agent's", () =>
  Effect.gen(function* () {
    const { f, lead } = yield* servicesWithALead
    yield* f.threads.settle(lead.id, noneSettled)

    const sendAs = (name: string, outside: boolean) =>
      f.threads.sendFrom({ name, outside }, lead.id, { message: "Go on", images: [] })

    const refused = yield* Effect.flip(sendAs("Claude Code", true))
    assert.include(String(refused), "only they can bring it back")
    assert.isTrue(yield* f.threads.isSettledLead(lead.id))

    yield* sendAs("Global chat", false)
    assert.isFalse(yield* f.threads.isSettledLead(lead.id))
  }),
)

it.live("lets a Settled Lead message no Thread, even one it didn't start", () =>
  Effect.gen(function* () {
    const { f, lead } = yield* servicesWithALead
    const other = yield* f.create()
    yield* f.threads.settle(lead.id, noneSettled)

    const refused = yield* f.threads
      .sendFrom({ threadId: lead.id }, other.id, { message: "Go on", images: [] })
      .pipe(Effect.flip)

    assert.include(String(refused), "The user settled you")
  }),
)

it.live("leaves a Thread of the Lead that is already Settled as it was", () =>
  Effect.gen(function* () {
    const { f, lead, start, settledAt } = yield* servicesWithALead
    const earlier = yield* start()
    const going = yield* start()
    yield* f.threads.settle(earlier.id, noneSettled)
    const before = yield* settledAt

    yield* f.threads.settle(lead.id, (id) => Effect.succeed(id === earlier.id))
    const after = yield* settledAt

    assert.strictEqual(after.get(earlier.id), before.get(earlier.id))
    assert.isString(after.get(lead.id))
    assert.strictEqual(after.get(going.id), after.get(lead.id))
  }),
)

it.live("settles neither the Lead nor its Threads when one can't be saved", () =>
  Effect.gen(function* () {
    const { f, lead, start, settledAt } = yield* servicesWithALead
    const thread = yield* start()
    yield* f.started
    yield* f.sql`CREATE TRIGGER refuse_settling BEFORE UPDATE OF settled_at ON thread
      WHEN NEW.started_by IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'refused'); END`

    assert.isTrue(Exit.isFailure(yield* Effect.exit(f.threads.settle(lead.id, noneSettled))))
    assert.deepStrictEqual(
      yield* settledAt,
      new Map([
        [lead.id, null],
        [thread.id, null],
      ]),
    )
    assert.strictEqual((yield* until(f.threads.settledByHand)).size, 0)
    assert.isEmpty(f.stops)
  }),
)

it.live("still stops the Lead's other Threads when one won't stop", () =>
  Effect.gen(function* () {
    const { f, lead, start } = yield* servicesWithALead
    const stuck = yield* start()
    const next = yield* start()
    yield* f.started
    yield* f.started
    yield* f.refuseStop(stuck.id)

    assert.isTrue(Exit.isFailure(yield* Effect.exit(f.threads.settle(lead.id, noneSettled))))
    assert.include(f.stops, next.id)
  }),
)

it.live("starts no Thread for a Lead that is settled while the Thread is being made", () =>
  Effect.gen(function* () {
    const { f, lead, start } = yield* servicesWithALead
    yield* f.whilePlacing(f.threads.settle(lead.id, noneSettled).pipe(Effect.orDie))

    assert.isTrue(Exit.isFailure(yield* Effect.exit(start())))
    assert.lengthOf(f.discarded, 1)
    const [threads] = yield* f.threads.watch().pipe(Stream.take(1), Stream.runCollect)
    assert.deepStrictEqual(
      threads?.map(({ id }) => id),
      [lead.id],
    )
    assert.isEmpty(f.starts)
  }),
)

it.live("keeps other Leads' Threads changing while a new Thread waits for its busy Lead", () =>
  Effect.gen(function* () {
    const { f, lead, start } = yield* servicesWithALead
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined).pipe(Effect.asVoid))
    yield* start()
    const other = yield* f.threads.createLead({ ...newLead, harness: "pi" })
    const itsThread = yield* f.threads.createFrom({ threadId: other.id }, newThread("Say hello"))

    const settling = yield* Effect.forkChild(
      f.threads.settle(lead.id, () =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as(false),
        ),
      ),
    )

    yield* Deferred.await(entered)
    const starting = yield* Effect.forkChild(start(), { startImmediately: true })

    yield* f.threads.ask(other, itsThread.id, asks("Pick a greeting"))

    yield* Deferred.succeed(release, undefined)
    yield* Fiber.join(settling)
    assert.isTrue(Exit.isFailure(yield* Fiber.await(starting)))
  }),
)

it.live("lets no message from the Lead reach its Thread while they are being settled", () =>
  Effect.gen(function* () {
    const held = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined).pipe(Effect.asVoid))

    const { f, lead, start } = yield* servicesWithALead.pipe(
      Effect.provideService(SqlStepGate, {
        statement: /UPDATE\s+thread\s+SET\s+settled_at\b/,
        held,
        release,
        writes: yield* Ref.make(0),
      }),
    )

    const thread = yield* start()
    yield* f.started

    const settling = yield* Effect.forkChild(f.threads.settle(lead.id, noneSettled))
    yield* Deferred.await(held)

    const sending = yield* Effect.forkChild(
      f.threads.sendFrom({ threadId: lead.id }, thread.id, { message: "Go on", images: [] }),
      { startImmediately: true },
    )

    yield* Deferred.succeed(release, undefined)
    yield* Fiber.join(settling)

    assert.isTrue(Exit.isFailure(yield* Fiber.await(sending)))
    const { turns } = yield* f.transcript(thread.id, (all) => all.turns.length > 0)
    assert.lengthOf(turns, 1)
  }),
)
