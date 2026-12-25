import { assert, it } from "@effect/vitest"
import {
  localPlace,
  type InboxItems,
  IssueDone,
  IssueInProgress,
  type IssueStanding,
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
import {
  callsFrom,
  filing,
  type Fixture,
  threadsFixture,
  glassCall,
  glassCalls,
  globalTurns,
  holding,
  lastSettled,
  leadWithAThread,
  startedWorkTold,
  threadEventsTold,
  repository,
  sayingWhereIssueStands,
  sendGlobal,
  settled,
  writingReport,
} from "../test/threadsFixture"
import { eventually } from "../test/eventually"
import { eventsTool, fail, failed, subscribe } from "../test/pullRequestUpdates"
import { commitIn } from "../test/syntheticCheckout"
import { issuePullRequestFor, openPullRequest } from "../test/threadWithPullRequest"
import { until } from "../test/until"
import { toldIn } from "./GlassSource"

const hiddenFromScriptedAskUser = (json: string) => json.replaceAll("ask", "\\u0061sk")

const createThread = (message: string) =>
  `call:create_thread ${hiddenFromScriptedAskUser(
    JSON.stringify({
      repository: { owner: repository.owner, repo: repository.repo },
      baseBranch: "main",
      place: localPlace,
      harness: "pi",
      model: null,
      effort: null,
      message,
    }),
  )}`

const startedThreadWithPullRequest = Effect.fnUntraced(function* () {
  const f = yield* threadsFixture
  yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })
  yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
  yield* sendGlobal(f.client, createThread("hold:open-7"))
  yield* globalTurns(f.client, settled(1))
  const [thread] = yield* f.threads
  assert.isDefined(thread)

  return { ...f, ...(yield* openPullRequest(f, thread, 7, {})) }
})

const startedWorkUpdates = (turns: ReadonlyArray<Turn>) =>
  turns.filter((turn) => startedWorkTold([turn]).length > 0)

it.live(
  "tells the Global chat in one Update about the Threads that finished during its own Turn, marking them seen",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

      yield* sendGlobal(f.client, createThread("hold:first"))
      yield* sendGlobal(f.client, createThread("hold:second"))
      yield* sendGlobal(f.client, "hold:global")
      yield* globalTurns(f.client, holding)

      const started = yield* f.threads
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
      yield* f.release("global")
      const turns = yield* globalTurns(f.client, settled(4))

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
        f.client.WatchInbox(),
        (items: InboxItems) =>
          items.every(
            (item) =>
              !Predicate.isTagged(item, "Thread") ||
              !started.some(({ id }) => id === item.thread.id),
          ),
        "the started Threads to leave the Inbox",
      )
    }),
)

it.live("keeps an Update about started work after restart without telling it again", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })
    yield* sendGlobal(f.client, createThread("Finish this"))

    const before = yield* globalTurns(
      f.client,
      (all) => startedWorkUpdates(all).length === 1 && all.every(({ ended }) => ended !== null),
    )

    const startedWorkUpdateId = startedWorkUpdates(before)[0]?.id
    const restarted = yield* f.restart
    yield* sendGlobal(restarted, "After restart")
    const after = yield* globalTurns(restarted, lastSettled("After restart"))

    assert.deepStrictEqual(
      startedWorkUpdates(after).map(({ id }) => id),
      [startedWorkUpdateId],
    )
    assert.deepStrictEqual(threadEventsTold(after), threadEventsTold(before))
  }),
)

it.live("tells the new Session about work started before Start fresh", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

    const asked = createThread("hold:first")
    yield* sendGlobal(f.client, asked)
    yield* globalTurns(f.client, settled(1))
    const [thread] = yield* f.threads
    assert.isDefined(thread)

    yield* f.client.StartGlobalChatFresh()
    yield* f.release("first")

    const [startedWorkUpdate] = yield* globalTurns(f.client, settled(1))

    assert.deepStrictEqual(
      startedWorkTold(startedWorkUpdate === undefined ? [] : [startedWorkUpdate]).map(
        ({ note, event }) => ["threadId" in event && event.threadId, event._tag, note],
      ),
      [[thread.id, "ThreadFinished", asked]],
    )

    yield* sendGlobal(f.client, "call:list_started_work")
    const [, listed] = yield* globalTurns(f.client, settled(2))

    assert.include(glassCalls(listed)?.[0]?.output, thread.id)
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

const recordedFinishes = Effect.fnUntraced(function* (f: Fixture) {
  const { events } = yield* eventsTool(f)

  const finished = events().pipe(
    Effect.map((found) =>
      found.flatMap((event) => (Predicate.isTagged(event, "ThreadFinished") ? [event] : [])),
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

it.live(
  "passes over a started Thread's finish that only an Update woke and that left its report as it was",
  () =>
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

it.live(
  "tells a started Thread's finish that only an Update woke once its branch moved past its report",
  () =>
    Effect.gen(function* () {
      const f = yield* startedThreadWithPullRequest()
      const { finishes, recorded } = yield* recordedFinishes(f)

      yield* recorded(1)
      yield* callsFrom(
        f,
        f.thread.id,
      )(writingReport({ changed: "Opened the PR.", checked: [], unchecked: [] }))
      yield* recorded(2)
      yield* f.send(f.thread.id, subscribe("Keep it green", f.pullRequest, ["ChecksFailed"]))
      yield* f.transcript(f.thread.id, settled(3))
      yield* recorded(3)

      commitIn(f.worktree(f.thread.id))
      fail(f.pullRequest, failed("lint"))
      yield* f.client.ListPullRequests()
      const turns = yield* f.transcript(f.thread.id, settled(4))
      assert.strictEqual(turns[3]?.context?._tag, "Update")
      yield* recorded(4)

      assert.sameMembers(yield* finishes, endedAt(turns, [0, 1, 2, 3]))
    }),
)

const reportIn = ({ report }: typeof ThreadFinishedEvent.Type) =>
  report?._tag === "Written" ? report.report.changed : report?._tag

it.live("tells a started Thread's Report once, however many messages it answers after it", () =>
  Effect.gen(function* () {
    const f = yield* startedThreadWithPullRequest()
    const { finished, recorded } = yield* recordedFinishes(f)
    const call = callsFrom(f, f.thread.id)

    yield* recorded(1)
    yield* call(writingReport({ changed: "Opened the PR.", checked: [], unchecked: [] }))
    yield* recorded(2)
    yield* f.send(f.thread.id, "Why did you settle?")
    yield* recorded(3)
    yield* f.send(f.thread.id, "Will it happen again?")
    yield* recorded(4)
    yield* call(writingReport({ changed: "Kept it open.", checked: [], unchecked: [] }))
    yield* recorded(5)

    assert.deepStrictEqual((yield* finished).map(reportIn), [
      "Kept it open.",
      undefined,
      undefined,
      "Opened the PR.",
      undefined,
    ])
  }),
)

it.live("tells a Report again once another Thread follows the Thread that wrote it", () =>
  Effect.gen(function* () {
    const f = yield* startedThreadWithPullRequest()
    const { recorded } = yield* recordedFinishes(f)

    yield* recorded(1)
    yield* callsFrom(
      f,
      f.thread.id,
    )(writingReport({ changed: "Opened the PR.", checked: [], unchecked: [] }))
    yield* recorded(2)

    const follower = yield* f.start("Say hello")
    yield* f.transcript(follower.id, settled(1))
    yield* f.send(
      follower.id,
      glassCall("send_thread_message", { threadId: f.thread.id, message: "Go on" }),
    )

    const turns = yield* f.transcript(follower.id, (all) => startedWorkTold(all).length > 0)

    assert.deepStrictEqual(
      startedWorkTold(turns).flatMap(({ event }) =>
        Predicate.isTagged(event, "ThreadFinished") ? [reportIn(event)] : [],
      ),
      ["Opened the PR."],
    )
  }),
)

it.live(
  "passes over a started Thread's finish while its background work runs, until it writes a new report",
  () =>
    Effect.gen(function* () {
      const f = yield* startedThreadWithPullRequest()
      const { finishes, recorded } = yield* recordedFinishes(f)

      yield* recorded(1)
      yield* f.send(f.thread.id, "start a background task")
      yield* f.transcript(f.thread.id, settled(2))

      yield* sendGlobal(f.client, createThread("Finish after it"))
      yield* globalTurns(f.client, (turns) => turns.length > 1 && settled(turns.length)(turns))
      const other = (yield* f.threads).find(({ id }) => id !== f.thread.id)
      assert.isDefined(other)
      const otherFinish = endedAt(yield* f.transcript(other.id, settled(1)), [0])
      yield* recorded(2)

      yield* callsFrom(
        f,
        f.thread.id,
      )(writingReport({ changed: "Opened the PR.", checked: [], unchecked: [] }))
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
        [{ subscriptions: [] }, { items: [] }].map((result) => ({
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
] as const)("tells the Global chat when the PR of a Thread it started %s", ([, state, kind]) =>
  Effect.gen(function* () {
    const f = yield* startedThreadWithPullRequest()

    f.pullRequest.edit({ state })
    yield* f.client.ListPullRequests()

    const turns = yield* globalTurns(f.client, (all) =>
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

const checkedHead = "7".repeat(40)

const markedReady = Effect.fnUntraced(function* (mergeFinishesIssue: boolean) {
  const f = yield* threadsFixture
  yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
  const lead = yield* f.startLead("The greeting.")
  const fromLead = callsFrom(f, lead.id)
  yield* fromLead(filing("Greet in French"))
  const { thread, pullRequest } = yield* issuePullRequestFor(f, fromLead, 1, 7)

  pullRequest.push({ head: { sha: checkedHead, files: {} } })
  yield* f.client.ListPullRequests()
  yield* until(f.client.WatchThreadPullRequests().pipe(listValues), (listed) =>
    listed.some(({ state }) => Predicate.isTagged(state, "Open") && state.head === checkedHead),
  )

  const ready = IssueInProgress.make({
    ready: {
      pullRequest: new PullRequestRef({
        owner: repository.owner,
        repo: repository.repo,
        number: 7,
      }),
      head: checkedHead,
      mergeFinishesIssue,
    },
  })

  yield* fromLead(sayingWhereIssueStands(1, ready))

  const standingWhere = (arrived: (standing: IssueStanding) => boolean) =>
    until(f.client.WatchIssues().pipe(listValues), ([issue]) =>
      issue === undefined ? false : arrived(issue.standing),
    ).pipe(Effect.map(([issue]) => issue?.standing))

  return { f, lead, thread, pullRequest, ready, standingWhere }
})

it.live("finishes an Issue when the PR its Lead checked merges, without waking the Lead", () =>
  Effect.gen(function* () {
    const { f, lead, thread, pullRequest, standingWhere } = yield* markedReady(true)

    pullRequest.edit({ state: "MERGED" })
    yield* f.client.ListPullRequests()

    assert.deepStrictEqual(
      yield* standingWhere(Predicate.not(Predicate.isTagged("InProgress"))),
      IssueDone.make({}),
    )

    const { events } = yield* eventsTool(f)

    const merged = yield* eventually(
      events().pipe(
        Effect.map((found) =>
          found.flatMap((event) =>
            Predicate.isTagged(event, "ThreadPullRequestMerged")
              ? [[event.threadId, event.finishedIssueOf]]
              : [],
          ),
        ),
        Effect.filterOrFail(
          (found) => found.length > 0,
          () => "Glass hasn't recorded the merge yet",
        ),
      ),
    )

    assert.deepStrictEqual(merged, [[thread.id, lead.id]])

    yield* f.send(lead.id, "Thanks")
    const turns = yield* f.transcript(lead.id, lastSettled("Thanks"))
    assert.notInclude(
      threadEventsTold(turns).map(([, kind]) => kind),
      "ThreadPullRequestMerged",
    )
  }),
)

it.live.each([
  ["more waits on the merge", false, checkedHead],
  ["the PR merged at a commit the Lead didn't check", true, "8".repeat(40)],
] as const)("wakes the Lead about a merge when %s", ([, mergeFinishesIssue, head]) =>
  Effect.gen(function* () {
    const { f, lead, pullRequest, ready, standingWhere } = yield* markedReady(mergeFinishesIssue)

    pullRequest.push({ head: { sha: head, files: {} } })
    pullRequest.edit({ state: "MERGED" })
    yield* f.client.ListPullRequests()

    yield* f.transcript(lead.id, (turns) =>
      threadEventsTold(turns).some(([, kind]) => kind === "ThreadPullRequestMerged"),
    )

    assert.deepStrictEqual(yield* standingWhere(() => true), ready)
  }),
)
