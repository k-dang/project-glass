import { assert, it } from "@effect/vitest"
import {
  type Checks,
  type NeedsYouItems,
  listValues,
  LoggedEvent,
  PullRequestRef,
  ThreadFinishedEvent,
  ThreadSubject,
  ThreadWaitingEvent,
  type Turn,
  TurnCutOff,
  TurnDone,
  TurnFailed,
  TurnInterrupted,
  Update,
} from "@glass/contracts"
import { DateTime, Effect, Predicate } from "effect"
import { TestClock } from "effect/testing"
import {
  callsFrom,
  createdBy,
  type Fixture,
  thisDevice,
  threadsFixture,
  threadsFixtureWith,
  glassCall,
  holding,
  presentingPlan,
  lastSettled,
  leadWithAThread,
  startedWorkTold,
  threadEventsTold,
  settled,
} from "../test/threadsFixture"
import { eventually } from "../test/eventually"
import { settledWhen } from "../test/standings"
import {
  checksRunning,
  eventsTool,
  fail,
  failed,
  pass,
  rerun,
  subscribe,
} from "../test/pullRequestUpdates"
import type { FakePullRequest, FakePullRequestSeed } from "../test/fakePullRequest"
import {
  greeterPullRequest,
  leadPullRequestFor,
  openPullRequest,
  pressMerge,
} from "../test/threadWithPullRequest"
import { threadItem } from "../test/needsYouWhen"
import { until } from "../test/until"
import { checksToTell, toldIn } from "./GlassSource"
import { prompt, promptText } from "./prompt"

const hiddenFromScriptedAskUser = (json: string) => json.replaceAll("ask", "\\u0061sk")

const createThread = (message: string) =>
  `call:create_thread ${hiddenFromScriptedAskUser(JSON.stringify(thisDevice(message)))}`

const startedThreadWithPullRequest = Effect.fnUntraced(function* (
  seed: Partial<FakePullRequestSeed> = {},
) {
  const f = yield* threadsFixture
  yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })
  yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
  const starter = yield* f.start(createThread("hold:open-7"))
  yield* f.transcript(starter.id, settled(1))
  const thread = (yield* f.threads).find(({ id }) => id !== starter.id)
  assert.isDefined(thread)

  return { ...f, starter, ...(yield* openPullRequest(f, thread, 7, seed)) }
})

const startedWorkUpdates = (turns: ReadonlyArray<Turn>) =>
  turns.filter((turn) => startedWorkTold([turn]).length > 0)

it.live(
  "tells a Thread in one Update about the Threads it started that finished during its own Turn, marking them seen",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

      const starter = yield* f.start(createThread("hold:first"))
      yield* f.send(starter.id, createThread("hold:second"))
      yield* f.send(starter.id, "hold:starter")
      yield* f.transcript(starter.id, holding)

      const started = (yield* f.threads).filter(({ id }) => id !== starter.id)
      assert.lengthOf(started, 2)

      yield* f.release("first")
      yield* f.release("second")

      const asked = yield* Effect.forEach(started, (thread) =>
        f
          .transcript(thread.id, settled(1))
          .pipe(Effect.map(([turn]) => [thread.id, "ThreadFinished", createThread(turn!.message)])),
      )

      const { events } = yield* eventsTool(f)

      yield* eventually(
        events().pipe(
          Effect.filterOrFail(
            (found) => found.filter(Predicate.isTagged("ThreadFinished")).length === 2,
            () => "Glass hasn't recorded both Threads finishing yet",
          ),
        ),
      )
      yield* f.release("starter")
      const turns = yield* f.transcript(starter.id, settled(4))

      assert.lengthOf(startedWorkUpdates(turns), 1)
      assert.strictEqual(turns[3]?.message, "")
      assert.sameDeepMembers(
        startedWorkTold(turns).map(({ note, event }) => [
          "threadId" in event && event.threadId,
          event._tag,
          note,
        ]),
        asked,
      )

      yield* until(
        f.client.WatchNeedsYou(),
        (items: NeedsYouItems) => started.every(({ id }) => threadItem(items, id) === undefined),
        "the started Threads to stop needing the user",
      )
    }),
)

it.live("keeps an Update about started work after restart without telling it again", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })
    const starter = yield* f.start(createThread("Finish this"))

    const before = yield* f.transcript(
      starter.id,
      (all) => startedWorkUpdates(all).length === 1 && all.every(({ ended }) => ended !== null),
    )

    const startedWorkUpdateId = startedWorkUpdates(before)[0]?.id
    const restarted = yield* f.restart
    yield* restarted.SendMessage({
      messageId: crypto.randomUUID(),
      threadId: starter.id,
      message: "After restart",
      images: [],
      feedback: [],
    })
    const after = yield* f.transcript(starter.id, lastSettled("After restart"), restarted)

    assert.deepStrictEqual(
      startedWorkUpdates(after).map(({ id }) => id),
      [startedWorkUpdateId],
    )
    assert.deepStrictEqual(threadEventsTold(after), threadEventsTold(before))
  }),
)

it("marks finished work seen only once an Update that told it reached the agent", () => {
  const at = DateTime.makeUnsafe("2026-11-27T12:00:00Z")
  const finished = ThreadFinishedEvent.make({ threadId: "started", name: "Started", endedAt: at })
  const waiting = ThreadWaitingEvent.make({ threadId: "asking", name: "Asking", requestId: "r1" })

  const update = Update.make({
    subscriptions: [
      {
        subscriptionId: "s1",
        subject: ThreadSubject.make({ threadId: "started" }),
        note: "",
        events: [
          new LoggedEvent({ id: 1, source: "glass", occurredAt: at, event: finished }),
          new LoggedEvent({ id: 2, source: "glass", occurredAt: at, event: waiting }),
        ],
      },
    ],
  })

  assert.deepStrictEqual(toldIn({ update, ended: { at, ending: TurnDone.make({}) } }), [finished])
  assert.deepStrictEqual(
    toldIn({ update, ended: { at, ending: TurnFailed.make({ reason: "Gone" }) } }),
    [],
  )

  for (const ending of [TurnInterrupted.make({}), TurnCutOff.make({})])
    assert.deepStrictEqual(toldIn({ update, ended: { at, ending } }), [])

  assert.deepStrictEqual(toldIn(null), [])
})

const recordedFinishes = Effect.fnUntraced(function* (f: Fixture, threadId?: string) {
  const { events } = yield* eventsTool(f)

  const finished = events().pipe(
    Effect.map((found) =>
      found.flatMap((event) =>
        Predicate.isTagged(event, "ThreadFinished") &&
        (threadId === undefined || event.threadId === threadId)
          ? [event]
          : [],
      ),
    ),
  )

  const finishes = finished.pipe(
    Effect.map((found) => found.map((event) => DateTime.formatIso(event.endedAt))),
  )

  const recorded = (count: number) =>
    eventually(
      finishes.pipe(
        Effect.filterOrFail(
          (found) => found.length === count,
          () => `Glass hasn't recorded ${count} finishes yet`,
        ),
      ),
    )

  return { finished, finishes, recorded }
})

const endedAt = (turns: ReadonlyArray<Turn>, at: ReadonlyArray<number>) =>
  at.map((index) => DateTime.formatIso(turns[index]!.ended!.at))

const anotherFinishes = Effect.fnUntraced(function* (
  f: Effect.Success<ReturnType<typeof startedThreadWithPullRequest>>,
) {
  yield* f.send(f.starter.id, createThread("Finish after it"))
  yield* f.transcript(f.starter.id, (turns) => turns.length > 1 && settled(turns.length)(turns))
  const other = (yield* f.threads).find(({ id }) => id !== f.thread.id && id !== f.starter.id)
  assert.isDefined(other)

  return endedAt(yield* f.transcript(other.id, settled(1)), [0])
})

it.live("passes over a started Thread's finish that only an Update woke", () =>
  Effect.gen(function* () {
    const f = yield* startedThreadWithPullRequest()
    const { finishes, recorded } = yield* recordedFinishes(f)

    yield* recorded(1)
    yield* f.send(f.thread.id, subscribe("Keep it green", f.pullRequest, ["ChecksFailed"]))
    yield* f.transcript(f.thread.id, settled(2))
    yield* recorded(2)

    fail(f.pullRequest, failed("lint"))
    yield* f.client.ListPullRequests()
    const woken = yield* f.transcript(f.thread.id, settled(3))
    assert.strictEqual(woken[2]?.context?._tag, "Update")

    yield* f.send(f.thread.id, "After")
    const turns = yield* f.transcript(f.thread.id, settled(4))
    yield* recorded(3)

    assert.sameMembers(yield* finishes, endedAt(turns, [0, 1, 3]))
  }),
)

it.live("tells a started Thread's finish once the subagent it waited on is stopped", () =>
  Effect.gen(function* () {
    const f = yield* startedThreadWithPullRequest()
    const { finishes, recorded } = yield* recordedFinishes(f)

    yield* recorded(1)
    yield* f.send(f.thread.id, "start a background subagent")
    const turns = yield* f.transcript(f.thread.id, settled(2))
    const otherFinish = yield* anotherFinishes(f)
    yield* recorded(2)

    yield* f.client.StopBackgroundTask({ threadId: f.thread.id, taskId: "background-1" })
    yield* recorded(3)

    assert.sameMembers(yield* finishes, [...endedAt(turns, [0, 1]), ...otherFinish])
  }),
)

it.live("tells only the finish of the Turn that a started Thread's subagent woke", () =>
  Effect.gen(function* () {
    const f = yield* startedThreadWithPullRequest()
    const { finishes, recorded } = yield* recordedFinishes(f)

    yield* recorded(1)
    yield* f.send(f.thread.id, "start a background subagent\nthen-hold:woken")
    yield* f.transcript(f.thread.id, (turns) => turns.length === 3 && holding(turns))
    yield* f.client.StopBackgroundTask({ threadId: f.thread.id, taskId: "background-1" })

    const otherFinish = yield* anotherFinishes(f)
    yield* recorded(2)

    yield* f.release("woken")
    const turns = yield* f.transcript(f.thread.id, settled(3))
    yield* recorded(3)

    assert.sameMembers(yield* finishes, [...endedAt(turns, [0, 2]), ...otherFinish])
  }),
)

it.live(
  "doesn't tell a Thread when the Lead it messaged finishes, while the Lead still hears from it",
  () =>
    Effect.gen(function* () {
      const { f, lead, thread } = yield* leadWithAThread()
      const fromThread = callsFrom(f, thread.id)

      yield* fromThread(
        glassCall("send_thread_message", { threadId: lead.id, message: "I opened the PR" }),
      )
      const [, reportedBack] = yield* f.transcript(thread.id, settled(2))
      yield* f.transcript(
        lead.id,
        (turns) =>
          settled(turns.length)(turns) &&
          startedWorkTold(turns).some(
            ({ event }) =>
              Predicate.isTagged(event, "ThreadFinished") &&
              DateTime.Equivalence(event.endedAt, reportedBack!.ended!.at),
          ),
      )
      yield* f.send(lead.id, "Thanks")
      yield* f.transcript(lead.id, lastSettled("Thanks"))

      const subscriptions = yield* fromThread(glassCall("list_subscriptions", {}))
      const started = yield* fromThread(glassCall("list_started_work", {}))

      assert.deepStrictEqual(
        [subscriptions, started],
        [{ subscriptions: [] }, { items: [], moreSettled: 0 }].map((result) => ({
          status: "done" as const,
          text: JSON.stringify(result),
        })),
      )
      assert.deepStrictEqual(threadEventsTold(yield* f.transcript(thread.id, settled(4))), [])
    }),
)

it.live.each([
  ["merges", "MERGED", "ThreadPullRequestMerged"],
  ["closes", "CLOSED", "ThreadPullRequestClosed"],
] as const)("tells a Thread when the PR of a Thread it started %s", ([, state, kind]) =>
  Effect.gen(function* () {
    const f = yield* startedThreadWithPullRequest()

    f.pullRequest.edit({ state })
    yield* f.client.ListPullRequests()

    const turns = yield* f.transcript(f.starter.id, (all) =>
      threadEventsTold(all).some(([, told]) => told === kind),
    )

    assert.deepStrictEqual(
      startedWorkTold(turns).flatMap(({ event }) =>
        event._tag === kind ? [[event.threadId, event.pullRequest.number]] : [],
      ),
      [[f.thread.id, 7]],
    )
  }),
)

const leadOpening = Effect.fnUntraced(function* (
  seed?: Partial<FakePullRequestSeed>,
  options: Parameters<typeof threadsFixtureWith>[0] = {},
) {
  const f = yield* threadsFixtureWith(options)
  yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
  const lead = yield* f.startLead("The greeting.")
  const fromLead = callsFrom(f, lead.id)

  const { thread, pullRequest } = yield* leadPullRequestFor(f, fromLead, 7, seed)

  return { f, lead, fromLead, thread, pullRequest }
})

const finishesTold = (turns: ReadonlyArray<Turn>, threadId: string) =>
  startedWorkTold(turns).flatMap(({ event }) =>
    Predicate.isTagged(event, "ThreadFinished") && event.threadId === threadId ? [event] : [],
  )

const checksIn = (events: ReadonlyArray<typeof ThreadFinishedEvent.Type>) =>
  events.map(({ openPullRequests = [] }) =>
    openPullRequests === "unread"
      ? openPullRequests
      : openPullRequests.map(({ pullRequest, checks }) => [pullRequest.number, checks]),
  )

it.live.each([
  ["passing", pass],
  ["failing", (pullRequest: FakePullRequest) => fail(pullRequest, failed("lint"))],
] as const)(
  "tells a Lead once that a Thread finished, after its PR's checks end %s",
  ([checks, end]) =>
    Effect.gen(function* () {
      const { f, lead, fromLead, thread, pullRequest } = yield* leadOpening(checksRunning)

      const other = createdBy(yield* fromLead(glassCall("create_thread", thisDevice("No PR"))))

      const before = yield* f.transcript(
        lead.id,
        (turns) => finishesTold(turns, other.id).length > 0 && settled(turns.length)(turns),
      )

      assert.deepStrictEqual(checksIn(finishesTold(before, other.id)), [[]])
      assert.deepStrictEqual(finishesTold(before, thread.id), [])

      end(pullRequest)
      yield* f.client.ListPullRequests()
      yield* f.transcript(lead.id, (turns) => finishesTold(turns, thread.id).length > 0)

      yield* f.client.ListPullRequests()
      yield* f.send(lead.id, "Thanks")
      const after = yield* f.transcript(lead.id, lastSettled("Thanks"))

      assert.deepStrictEqual(checksIn(finishesTold(after, thread.id)), [[[7, checks]]])
    }),
)

const endSubscriptions = Effect.fnUntraced(function* (f: Fixture, threadId: string) {
  const subscriptions = yield* until(
    f.client.WatchSubscriptions({ subscriber: threadId }),
    (all) => all.length > 0,
  )

  for (const { id } of subscriptions)
    yield* f.client.EndSubscription({ subscriber: threadId, subscriptionId: id })
})

const finishTimes = (turns: ReadonlyArray<Turn>, threadId: string) =>
  finishesTold(turns, threadId).map((event) => DateTime.formatIso(event.endedAt))

it.live(
  "tells a Lead a Thread finished while its command runs, and again once a Turn the command started ends",
  () =>
    Effect.gen(function* () {
      const { f, lead, thread } = yield* leadWithAThread()

      const told = (count: number) =>
        f
          .transcript(lead.id, (turns) => finishesTold(turns, thread.id).length === count)
          .pipe(Effect.map((turns) => finishTimes(turns, thread.id)))

      yield* told(1)
      yield* f.send(thread.id, "start a background task\nthen-after:tested")
      const replied = yield* f.transcript(thread.id, settled(2))
      assert.deepStrictEqual(yield* told(2), endedAt(replied, [0, 1]))

      yield* f.release("tested")
      const reported = yield* f.transcript(thread.id, settled(3))
      assert.deepStrictEqual(yield* told(3), endedAt(reported, [0, 1, 2]))
    }),
)

const updateTelling = (turns: ReadonlyArray<Turn>, threadId: string, at: string) => {
  const turn = turns.find((one) => finishTimes([one], threadId).includes(at))
  assert.isDefined(turn)

  return promptText(prompt(turn.message, [], { threadId: "lead", context: turn.context }))
}

it.live("tells a Lead once what the user wrote to its Thread, and not what the Lead wrote", () =>
  Effect.gen(function* () {
    const { f, lead, fromLead, thread } = yield* leadWithAThread()

    const updateAfter = Effect.fnUntraced(function* (count: number) {
      const ended = yield* f.transcript(thread.id, settled(count))
      const [at] = endedAt(ended, [count - 1])

      const told = yield* f.transcript(lead.id, (turns) =>
        finishTimes(turns, thread.id).includes(at!),
      )

      return updateTelling(told, thread.id, at!)
    })

    assert.notInclude(yield* updateAfter(1), "<user_wrote>")

    yield* fromLead(
      glassCall("send_thread_message", { threadId: thread.id, message: "Redo it\nhold:redo" }),
    )
    yield* f.transcript(thread.id, (turns) => turns.length === 2 && holding(turns))
    yield* f.client.Steer({
      threadId: thread.id,
      message: "Leave the signup page alone",
      images: [],
    })
    yield* f.release("redo")

    assert.include(
      yield* updateAfter(2),
      "<user_wrote>\nLeave the signup page alone\n</user_wrote>",
    )

    yield* f.send(thread.id, "Use a blue button")

    assert.include(yield* updateAfter(3), "<user_wrote>\nUse a blue button\n</user_wrote>")

    yield* fromLead(
      glassCall("send_thread_message", { threadId: thread.id, message: "Anything left?" }),
    )
    assert.notInclude(yield* updateAfter(4), "<user_wrote>")
  }),
)

const takeEveryUpdateSlot = Effect.fnUntraced(function* (f: Fixture) {
  const pullRequest = f.github.seedPullRequest(greeterPullRequest(8, "feature/busy"))

  const busy = yield* Effect.forEach([1, 2, 3], () =>
    f.start(subscribe("Keep it green\nduring-update:hold:busy", pullRequest)),
  )

  for (const { id } of busy) yield* f.transcript(id, settled(1))
  fail(pullRequest, failed("lint"))
  yield* f.client.ListPullRequests()

  for (const { id } of busy)
    yield* f.transcript(id, (turns) => turns.length === 2 && holding(turns.slice(-1)))
})

it.live("tells a Lead of a failing check only once its Thread has dealt with it", () =>
  Effect.gen(function* () {
    const { f, lead, fromLead, thread, pullRequest } = yield* leadOpening(checksRunning)
    yield* takeEveryUpdateSlot(f)

    fail(pullRequest, failed("lint"))
    yield* f.client.ListPullRequests()

    const other = createdBy(yield* fromLead(glassCall("create_thread", thisDevice("No PR"))))
    yield* (yield* recordedFinishes(f, other.id)).recorded(1)
    assert.isEmpty(yield* (yield* recordedFinishes(f, thread.id)).finishes)

    yield* f.release("busy")
    const worked = yield* f.transcript(thread.id, settled(2))

    const heard = yield* f.transcript(lead.id, (turns) => finishesTold(turns, thread.id).length > 0)

    assert.deepStrictEqual(checksIn(finishesTold(heard, thread.id)), [[[7, "failing"]]])
    assert.deepStrictEqual(finishTimes(heard, thread.id), endedAt(worked, [1]))
  }),
)

it.live(
  "tells a Lead of a check that failed after it heard of the finish, once Glass gave up",
  () =>
    Effect.gen(function* () {
      const { f, lead, thread, pullRequest } = yield* leadOpening()
      yield* f.transcript(lead.id, (turns) => finishesTold(turns, thread.id).length === 1)

      for (const run of [1, 2, 3]) {
        fail(pullRequest, failed("lint", run))
        yield* f.client.ListPullRequests()
        yield* f.transcript(thread.id, settled(1 + run))
        yield* f.client.ListPullRequests()
        yield* f.transcript(lead.id, (turns) => finishesTold(turns, thread.id).length === 1 + run)
        rerun(pullRequest)
        yield* f.client.ListPullRequests()
      }

      yield* until(
        f.client.WatchSubscriptions({ subscriber: thread.id }),
        (subscriptions) => subscriptions.length === 0,
      )

      pullRequest.push({ head: { sha: "h7-pushed", files: {} } })
      fail(pullRequest, failed("lint", 4))
      yield* f.client.ListPullRequests()

      const worked = yield* f.transcript(thread.id, settled(4))

      const heard = yield* f.transcript(
        lead.id,
        (turns) => finishesTold(turns, thread.id).length === 5,
      )

      assert.deepStrictEqual(finishTimes(heard, thread.id), endedAt(worked, [0, 1, 2, 3, 3]))
      assert.deepStrictEqual(checksIn(finishesTold(heard, thread.id)), [
        [[7, "passing"]],
        [[7, "failing"]],
        [[7, "failing"]],
        [[7, "failing"]],
        [[7, "failing"]],
      ])
    }),
)

it.live("holds a failing check from a Lead while Glass can't read which check failed", () =>
  Effect.gen(function* () {
    let failing = false

    const { f, lead, fromLead, thread, pullRequest } = yield* leadOpening(checksRunning, {
      beforeRequest: ({ graphql }) =>
        failing && graphql?.operationName === "SubscribedPullRequests" ? 503 : undefined,
    })

    failing = true
    fail(pullRequest, failed("lint"))
    yield* f.client.ListPullRequests()

    const other = createdBy(yield* fromLead(glassCall("create_thread", thisDevice("No PR"))))
    yield* (yield* recordedFinishes(f, other.id)).recorded(1)
    assert.isEmpty(yield* (yield* recordedFinishes(f, thread.id)).finishes)

    failing = false
    yield* f.client.ListPullRequests()
    const worked = yield* f.transcript(thread.id, settled(2))
    const heard = yield* f.transcript(lead.id, (turns) => finishesTold(turns, thread.id).length > 0)

    assert.deepStrictEqual(finishTimes(heard, thread.id), endedAt(worked, [1]))
  }),
)

it.live("tells a Lead of a failing check Glass couldn't read more about for 15 minutes", () =>
  Effect.gen(function* () {
    const clock = yield* TestClock.make()
    yield* clock.setTime(Date.now())

    const { f, lead, thread, pullRequest } = yield* leadOpening(checksRunning, {
      clock,
      beforeRequest: ({ graphql }) =>
        graphql?.operationName === "SubscribedPullRequests" ? 503 : undefined,
    })

    fail(pullRequest, failed("lint"))
    yield* clock.adjust("1 minute")
    yield* f.client.ListPullRequests()
    yield* clock.adjust("20 minutes")

    const heard = yield* f.transcript(lead.id, (turns) => finishesTold(turns, thread.id).length > 0)

    assert.deepStrictEqual(checksIn(finishesTold(heard, thread.id)), [[[7, "failing"]]])
  }),
)

it.live("tells a Lead at once of a failing check when its Thread's bell is off", () =>
  Effect.gen(function* () {
    const { f, lead, thread, pullRequest } = yield* leadOpening(checksRunning)
    yield* endSubscriptions(f, thread.id)

    fail(pullRequest, failed("lint"))
    yield* f.client.ListPullRequests()

    const heard = yield* f.transcript(lead.id, (turns) => finishesTold(turns, thread.id).length > 0)

    assert.deepStrictEqual(checksIn(finishesTold(heard, thread.id)), [[[7, "failing"]]])
    assert.lengthOf(yield* f.transcript(thread.id, settled(1)), 1)
  }),
)

it.live("tells a Lead of a check that fails after 15 minutes when its Thread's bell is off", () =>
  Effect.gen(function* () {
    const clock = yield* TestClock.make()
    yield* clock.setTime(Date.now())
    const { f, lead, thread, pullRequest } = yield* leadOpening(checksRunning, { clock })
    yield* endSubscriptions(f, thread.id)

    yield* clock.adjust("1 minute")
    yield* f.client.ListPullRequests()
    yield* clock.adjust("20 minutes")
    yield* f.transcript(lead.id, (turns) => finishesTold(turns, thread.id).length === 1)

    fail(pullRequest, failed("lint"))
    yield* f.client.ListPullRequests()

    const heard = yield* f.transcript(
      lead.id,
      (turns) => finishesTold(turns, thread.id).length === 2,
    )

    assert.deepStrictEqual(checksIn(finishesTold(heard, thread.id)), [
      [[7, "running"]],
      [[7, "failing"]],
    ])
    assert.lengthOf(yield* f.transcript(thread.id, settled(1)), 1)
  }),
)

it.live("doesn't tell a Lead the old checks of a PR whose rerun checks Glass couldn't read", () =>
  Effect.gen(function* () {
    let failing = false

    const { f, lead, fromLead, thread, pullRequest } = yield* leadOpening(
      { checks: "FAILURE", checkContexts: [failed("lint")] },
      {
        beforeRequest: ({ graphql }) =>
          failing && graphql?.operationName === "PullRequestObservations" ? 503 : undefined,
      },
    )

    yield* f.transcript(lead.id, (turns) => finishesTold(turns, thread.id).length === 1)

    failing = true
    rerun(pullRequest)
    yield* f.send(thread.id, "Rerun the checks")
    yield* f.transcript(thread.id, settled(3))
    yield* f.client.ListPullRequests()

    const other = createdBy(yield* fromLead(glassCall("create_thread", thisDevice("No PR"))))

    const before = yield* f.transcript(
      lead.id,
      (turns) => finishesTold(turns, other.id).length > 0 && settled(turns.length)(turns),
    )

    assert.deepStrictEqual(checksIn(finishesTold(before, thread.id)), [[[7, "failing"]]])

    failing = false
    pass(pullRequest)
    yield* f.client.ListPullRequests()

    const after = yield* f.transcript(
      lead.id,
      (turns) => finishesTold(turns, thread.id).length === 2,
    )

    assert.deepStrictEqual(checksIn(finishesTold(after, thread.id)).at(-1), [[7, "passing"]])
  }),
)

it.live("tells a Lead that a Thread finished after 15 minutes without reaching GitHub", () =>
  Effect.gen(function* () {
    const clock = yield* TestClock.make()
    yield* clock.setTime(Date.now())
    let offline = false

    const f = yield* threadsFixtureWith({
      clock,
      beforeRequest: () => (offline ? "disconnect" : undefined),
    })

    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
    const lead = yield* f.startLead("The greeting.")
    offline = true

    const thread = createdBy(
      yield* callsFrom(f, lead.id)(glassCall("create_thread", thisDevice("Say hi"))),
    )

    yield* f.transcript(thread.id, settled(1))
    yield* Effect.flip(f.client.ListPullRequests())
    yield* clock.adjust("20 minutes")

    const turns = yield* f.transcript(lead.id, (all) => finishesTold(all, thread.id).length > 0)

    assert.deepStrictEqual(checksIn(finishesTold(turns, thread.id)), ["unread"])
  }),
)

it.live(
  "still tells a Thread, then its Lead, of a failing check while Glass can't read checks",
  () =>
    Effect.gen(function* () {
      const clock = yield* TestClock.make()
      yield* clock.setTime(Date.now())
      let unreadable = false

      const { f, lead, fromLead, thread, pullRequest } = yield* leadOpening(undefined, {
        clock,
        beforeRequest: ({ graphql }) =>
          unreadable && graphql?.operationName === "PullRequestObservations" ? 503 : undefined,
      })

      const other = createdBy(yield* fromLead(glassCall("create_thread", thisDevice("hold:other"))))

      yield* clock.adjust("1 minute")
      yield* f.client.ListPullRequests()
      yield* f.transcript(lead.id, (turns) => finishesTold(turns, thread.id).length === 1)
      yield* takeEveryUpdateSlot(f)

      fail(pullRequest, failed("lint"))
      yield* f.client.ListPullRequests()
      unreadable = true
      yield* f.client.ListPullRequests()
      yield* clock.adjust("20 minutes")

      yield* f.release("other")
      yield* f.transcript(other.id, settled(1))
      yield* f.client.ListPullRequests()
      yield* (yield* recordedFinishes(f, other.id)).recorded(1)
      const { finishes, recorded } = yield* recordedFinishes(f, thread.id)
      assert.lengthOf(yield* finishes, 1)

      yield* f.release("busy")
      const worked = yield* f.transcript(thread.id, settled(2))
      yield* recorded(2)

      unreadable = false
      yield* f.client.ListPullRequests()

      const heard = yield* f.transcript(
        lead.id,
        (turns) => finishesTold(turns, thread.id).length === 3,
      )

      assert.deepStrictEqual(checksIn(finishesTold(heard, thread.id)), [
        [[7, "passing"]],
        "unread",
        [[7, "failing"]],
      ])
      assert.deepStrictEqual(finishTimes(heard, thread.id), endedAt(worked, [0, 1, 1]))
    }),
)

it.live("tells a Thread that isn't a Lead at once, while the PR's checks still run", () =>
  Effect.gen(function* () {
    const f = yield* startedThreadWithPullRequest(checksRunning)

    const turns = yield* f.transcript(
      f.starter.id,
      (all) => finishesTold(all, f.thread.id).length > 0,
    )

    assert.deepStrictEqual(checksIn(finishesTold(turns, f.thread.id)), [[]])
  }),
)

const ENDED_AT = DateTime.makeUnsafe("2026-12-31T17:00:00Z")

const seconds = (after: number) => DateTime.add(ENDED_AT, { seconds: after })

it.each<
  [string, ReadonlyArray<Checks>, number | null, number, "wait" | "tell" | "say they're unread"]
>([
  ["GitHub was never read", [], null, 60, "wait"],
  ["GitHub was last read as the Turn ended", ["passing"], 0, 60, "wait"],
  ["there is no PR", [], 1, 2, "tell"],
  ["checks run", ["running"], 60, 61, "wait"],
  ["checks passed", ["passing"], 1, 2, "tell"],
  ["checks failed", ["failing"], 1, 2, "tell"],
  ["checks may not have appeared yet", ["unavailable"], 15, 60, "wait"],
  ["there are no checks", ["unavailable"], 16, 60, "tell"],
  ["one of two PRs has running checks", ["passing", "running"], 60, 61, "wait"],
  ["checks ran for almost 15 minutes", ["running"], 890, 899, "wait"],
  ["checks ran for 15 minutes", ["running"], 890, 900, "tell"],
  ["GitHub wasn't read for 15 minutes", ["passing"], 0, 900, "say they're unread"],
])("decides which checks to tell a Lead when %s", (_when, checks, readAt, now, expected) => {
  const open = checks.map((one, index) => ({
    pullRequest: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: index + 1 }),
    checks: one,
  }))

  const read = { open, readAt: readAt === null ? null : seconds(readAt) }

  assert.deepStrictEqual(
    checksToTell(read, ENDED_AT, seconds(now)),
    { wait: "wait" as const, tell: open, "say they're unread": "unread" as const }[expected],
  )
})

const mergeOnGitHub = (_client: Fixture["client"], pullRequest: FakePullRequest) =>
  Effect.sync(() => pullRequest.edit({ state: "MERGED" }))

it.live.each([
  ["on GitHub", mergeOnGitHub],
  ["from Glass", pressMerge],
] as const)("settles a Lead's Thread once its PR merges %s, and tells the Lead", ([, merge]) =>
  Effect.gen(function* () {
    const { f, lead, fromLead, thread, pullRequest } = yield* leadOpening()

    yield* merge(f.client, pullRequest)
    yield* f.client.ListPullRequests()

    yield* settledWhen(f.client, (ids) => ids.includes(thread.id))

    const turns = yield* f.transcript(lead.id, (all) => mergesTold(all).length > 0)
    assert.deepStrictEqual(
      mergesTold(turns).map(({ threadId }) => threadId),
      [thread.id],
    )

    const listing = glassCall("list_started_work", { settled: true })
    assert.include((yield* fromLead(listing)).text, '"state":"Merged"')
  }),
)

it.live(
  "keeps a Lead's Thread going while another of its PRs is open, and tells the Lead of each merge",
  () =>
    Effect.gen(function* () {
      const { f, lead, thread, pullRequest } = yield* leadOpening()
      const second = f.github.seedPullRequest(greeterPullRequest(8, thread.branch!))
      yield* f.client.ListPullRequests()

      yield* until(f.client.WatchThreadPullRequests().pipe(listValues), (all) => all.length === 2)

      for (const merging of [pullRequest, second]) {
        merging.edit({ state: "MERGED" })
        yield* f.client.ListPullRequests()
        yield* f.transcript(lead.id, (turns) =>
          mergesTold(turns).some(({ pullRequest: { number } }) => number === merging.number),
        )

        const ids = yield* settledWhen(
          f.client,
          (all) => merging === pullRequest || all.includes(thread.id),
        )

        assert.strictEqual(ids.includes(thread.id), merging === second)
      }
    }),
)

const mergesTold = (turns: ReadonlyArray<Turn>) =>
  turns.flatMap(({ context }) =>
    Predicate.isTagged(context, "Update")
      ? context.subscriptions.flatMap(({ events }) =>
          events.flatMap(({ event }) =>
            Predicate.isTagged(event, "ThreadPullRequestMerged") ? [event] : [],
          ),
        )
      : [],
  )

it.live(
  "leaves a Lead asleep while the user discusses a plan, unless the Lead asks the planner",
  () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, thread } = yield* leadWithAThread()
      const fromThread = callsFrom(f, thread.id)
      const { finished, recorded } = yield* recordedFinishes(f, thread.id)

      yield* fromThread(glassCall("save_glass_doc", { name: "french-plan", text: "The plan." }))
      yield* recorded(2)
      yield* fromThread(presentingPlan("french-plan"))
      yield* recorded(3)
      yield* f.send(thread.id, "Why bonjour?")
      yield* recorded(4)
      yield* fromLead(
        glassCall("send_thread_message", { threadId: thread.id, message: "Does it need a test?" }),
      )

      yield* recorded(5)
      assert.sameOrderedMembers(
        (yield* finished).map(({ planFor }) => planFor ?? null),
        [null, lead.id, lead.id, null, null],
      )

      assert.sameOrderedMembers(
        (yield* finished).map(({ userWrote }) => userWrote?.includes("Why bonjour?") ?? null),
        [true, null, null, false, null],
      )

      const heard = (turns: Parameters<typeof threadEventsTold>[0]) =>
        threadEventsTold(turns).filter(
          ([id, kind]) => id === thread.id && kind === "ThreadFinished",
        )

      const turns = yield* f.transcript(
        lead.id,
        (all) => heard(all).length >= 3 && all.every(({ ended }) => ended !== null),
      )

      assert.lengthOf(heard(turns), 3)
    }),
)
