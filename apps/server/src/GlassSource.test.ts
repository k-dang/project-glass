import { assert, it } from "@effect/vitest"
import {
  localPlace,
  type NeedsYouItems,
  IssueDone,
  IssueInProgress,
  listValues,
  type IssueStanding,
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
import { DateTime, Deferred, Effect, Logger, Predicate } from "effect"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import {
  callsFrom,
  filing,
  type Fixture,
  threadsFixture,
  glassCall,
  holding,
  issuesWhere,
  presentingPlan,
  lastSettled,
  leadWithAThread,
  startedWorkTold,
  threadEventsTold,
  repository,
  sayingWhereIssueStands,
  settled,
  writingReport,
} from "../test/threadsFixture"
import { eventually } from "../test/eventually"
import { eventsTool, fail, failed, subscribe } from "../test/pullRequestUpdates"
import type { FakePullRequest } from "../test/fakePullRequest"
import { commitIn } from "../test/syntheticCheckout"
import { issuePullRequestFor, openPullRequest, pressMerge } from "../test/threadWithPullRequest"
import { threadItem } from "../test/needsYouWhen"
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
  const starter = yield* f.start(createThread("hold:open-7"))
  yield* f.transcript(starter.id, settled(1))
  const thread = (yield* f.threads).find(({ id }) => id !== starter.id)
  assert.isDefined(thread)

  return { ...f, starter, ...(yield* openPullRequest(f, thread, 7, {})) }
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
      const { finished, finishes, recorded } = yield* recordedFinishes(f)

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

      const [moved] = yield* finished
      assert.isTrue(moved?.report?.outdated)
      assert.match(moved?.lastMessage ?? "", /^Reply to: /)
    }),
)

const reportIn = ({ report }: typeof ThreadFinishedEvent.Type) => report?.report.changed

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

    const told = (yield* finished).map((event) => reportIn(event) ?? event.lastMessage)

    assert.deepStrictEqual(told.slice(0, 4), [
      "Kept it open.",
      "Reply to: Will it happen again?",
      "Reply to: Why did you settle?",
      "Opened the PR.",
    ])
  }),
)

it.live("says when only the user wrote to a started Thread since its last finish", () =>
  Effect.gen(function* () {
    const f = yield* startedThreadWithPullRequest()
    const { finished, recorded } = yield* recordedFinishes(f)

    const starterSends = (message: string) =>
      f.send(f.starter.id, glassCall("send_thread_message", { threadId: f.thread.id, message }))

    yield* recorded(1)
    yield* f.send(f.thread.id, "Why did you settle?")
    yield* recorded(2)
    yield* starterSends("Go on")
    yield* recorded(3)
    yield* starterSends("hold:both")
    yield* f.transcript(f.thread.id, (turns) => holding(turns.slice(3)))
    yield* f.client.Steer({ threadId: f.thread.id, message: "And this", images: [] })
    yield* f.release("both")
    yield* recorded(4)

    const asked = (yield* finished).map(({ askedByUser }) => askedByUser === true)

    assert.deepStrictEqual(asked, [false, false, true, false])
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

      const otherFinish = yield* anotherFinishes(f)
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

it.live("tells a started Thread's finish once the background work it waited on is stopped", () =>
  Effect.gen(function* () {
    const f = yield* startedThreadWithPullRequest()
    const { finishes, recorded } = yield* recordedFinishes(f)

    yield* recorded(1)
    yield* f.send(f.thread.id, "start a background task")
    const turns = yield* f.transcript(f.thread.id, settled(2))
    const otherFinish = yield* anotherFinishes(f)
    yield* recorded(2)

    yield* f.client.StopBackgroundTask({ threadId: f.thread.id, taskId: "background-1" })
    yield* recorded(3)

    assert.sameMembers(yield* finishes, [...endedAt(turns, [0, 1]), ...otherFinish])
  }),
)

it.live("tells only the finish of the Turn that a started Thread's background work woke", () =>
  Effect.gen(function* () {
    const f = yield* startedThreadWithPullRequest()
    const { finishes, recorded } = yield* recordedFinishes(f)

    yield* recorded(1)
    yield* f.send(f.thread.id, "start a background task\nthen-hold:woken")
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

const checkedHead = "7".repeat(40)

const markedReady = Effect.fnUntraced(function* (mergeFinishesIssue: boolean) {
  const f = yield* threadsFixture
  yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
  const lead = yield* f.startLead("The greeting.")
  const fromLead = callsFrom(f, lead.id)
  yield* fromLead(filing("Greet in French"))

  const { thread, pullRequest } = yield* issuePullRequestFor(f, fromLead, 1, 7, {
    head: { sha: checkedHead, files: {} },
  })

  const ready = IssueInProgress.make({
    ready: {
      pullRequest: new PullRequestRef(pullRequest),
      head: checkedHead,
      mergeFinishesIssue,
    },
  })

  yield* fromLead(sayingWhereIssueStands(1, ready))

  const standingWhere = (arrived: (standing: IssueStanding) => boolean) =>
    issuesWhere(f, ([issue]) => (issue === undefined ? false : arrived(issue.standing))).pipe(
      Effect.map(([issue]) => issue?.standing),
    )

  return { f, lead, fromLead, thread, pullRequest, ready, standingWhere }
})

const mergeOnGitHub = (_client: Fixture["client"], pullRequest: FakePullRequest) =>
  Effect.sync(() => pullRequest.edit({ state: "MERGED" }))

it.live.each([
  ["on GitHub", mergeOnGitHub],
  ["from Glass", pressMerge],
] as const)(
  "finishes an Issue once when its checked PR merges %s, without waking its Lead",
  ([, merge]) =>
    Effect.gen(function* () {
      const { f, lead, fromLead, thread, pullRequest, standingWhere } = yield* markedReady(true)

      yield* merge(f.client, pullRequest)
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
                ? [[event.threadId, event.doneIssueOf]]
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

      const listing = glassCall("list_started_work", {})
      assert.include((yield* fromLead(listing)).text, '"state":"Merged"')

      const turns = yield* f.transcript(lead.id, lastSettled(listing))
      assert.notInclude(
        threadEventsTold(turns).map(([, kind]) => kind),
        "ThreadPullRequestMerged",
      )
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
  "finishes each Issue a merged PR was ready for, and wakes the Lead for those it leaves open",
  () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, thread, pullRequest, ready } = yield* markedReady(true)
      yield* fromLead(filing("Greet in German"))
      yield* fromLead(filing("Greet in Dutch"))
      yield* fromLead(filing("Announce the greetings"))
      yield* fromLead(sayingWhereIssueStands(2, ready))
      yield* fromLead(
        sayingWhereIssueStands(
          3,
          IssueInProgress.make({ ready: { ...ready.ready!, mergeFinishesIssue: false } }),
        ),
      )
      yield* fromLead(sayingWhereIssueStands(4, IssueInProgress.make({ waitsFor: 1 })))

      yield* mergeOnGitHub(f.client, pullRequest)
      yield* f.client.ListPullRequests()

      const turns = yield* f.transcript(lead.id, (all) => mergesTold(all).length > 0)
      assert.deepStrictEqual(
        mergesTold(turns).map(({ threadId, leavesIssues }) => [threadId, leavesIssues?.toSorted()]),
        [[thread.id, [3, 4]]],
      )

      const standings = (yield* issuesWhere(f, () => true))
        .toSorted((a, b) => a.number - b.number)
        .map(({ standing }) => standing._tag)

      assert.deepStrictEqual(standings, ["Done", "Done", "InProgress", "InProgress"])
    }),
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
        (yield* finished).map(({ planOnIssueOf }) => planOnIssueOf ?? null),
        [null, lead.id, lead.id, null, null],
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

it.live("doesn't list a PR as merged when its Issue can't be saved as Done", () =>
  Effect.gen(function* () {
    const refused = yield* Deferred.make<void>()

    const logger = Logger.make(({ message }) => {
      if (String(message).includes("Couldn't save the Issues' PRs"))
        Deferred.doneUnsafe(refused, Effect.void)
    })

    const { f, pullRequest } = yield* markedReady(true).pipe(Effect.provide(Logger.layer([logger])))

    const database = new DatabaseSync(join(f.home, ".project-glass", "glass.db"))
    database.exec(`
      CREATE TRIGGER refuse_done BEFORE INSERT ON issue
      WHEN json_extract(NEW.standing, '$._tag') = 'Done'
      BEGIN SELECT RAISE(ABORT, 'refused'); END
    `)
    database.close()

    pullRequest.edit({ state: "MERGED" })
    yield* f.client.ListPullRequests()
    yield* Deferred.await(refused)

    const listed = yield* until(f.client.WatchThreadPullRequests().pipe(listValues))
    assert.deepStrictEqual(
      listed.map(({ state }) => state._tag),
      ["Open"],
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
