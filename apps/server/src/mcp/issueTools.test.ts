import { assert, describe, it } from "@effect/vitest"
import {
  Issue,
  LeadAsks,
  VisualizationShown,
  IssueDone,
  IssueInProgress,
  PullRequestRef,
  type ThreadPullRequest,
  listValues,
  referenceText,
} from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import { VIEWER } from "../../test/fakePullRequest"
import { issuePullRequestFor } from "../../test/threadWithPullRequest"
import {
  calledBy,
  callsFrom,
  callsIn,
  callsSettled,
  createdBy,
  decodeCall,
  filing,
  forIssue,
  glassCall,
  holding,
  issuesWhere,
  leadWithAThread,
  presentingPlan,
  sayingWhereIssueStands,
  settled,
  thisDevice,
  threadsFixture,
} from "../../test/threadsFixture"
import { settledWhen } from "../../test/standings"
import { asks } from "../../test/asks"
import { until } from "../../test/until"

const decodeIssue = decodeCall(Schema.Struct({ issue: Issue }))

const decodeShown = decodeCall(VisualizationShown)

const decodeStood = decodeCall(
  Schema.Struct({ issue: Issue, note: Schema.optionalKey(Schema.String) }),
)

const decodeListed = decodeCall(
  Schema.Struct({
    threads: Schema.Array(
      Schema.Struct({
        thread: Schema.Struct({ id: Schema.String }),
        issues: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              number: Schema.Int,
              title: Schema.String,
              standing: Schema.String,
              needsYou: Schema.optionalKey(Schema.String),
              questions: Schema.optionalKey(
                Schema.Array(
                  Schema.Struct({ ask: Schema.String, options: Schema.Array(Schema.String) }),
                ),
              ),
              readyPullRequest: Schema.optionalKey(PullRequestRef),
              waitsFor: Schema.optionalKey(Schema.Int),
              stalled: Schema.Boolean,
            }),
          ),
        ),
      }),
    ),
  }),
)

const kept = (issues: ReadonlyArray<Issue>) =>
  issues
    .map(({ number, changedAt, pullRequests }) => ({
      number,
      changedAt,
      pullRequests: pullRequests.map(referenceText),
    }))
    .toSorted((a, b) => a.number - b.number)

const askingAbout = (visualization: string) =>
  sayingWhereIssueStands(
    1,
    LeadAsks.make({
      decision: {
        ...asks("Pick a greeting").decision,
        figures: [{ visualization, caption: "Both greetings" }],
      },
    }),
  )

describe("A Lead's Issues", () => {
  it.live("are filed, changed and said to stand by their own Lead alone", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const other = yield* f.startLead("The docs.")
      const fromLead = callsFrom(f, lead.id)

      const filed = yield* fromLead(filing("Greet in French"))
      assert.equal(decodeIssue(filed).issue.number, 1)

      yield* fromLead(
        glassCall("change_issue", { number: 1, description: "Say bonjour, not hello." }),
      )

      const stood = yield* fromLead(sayingWhereIssueStands(1, asks("Pick a greeting")))

      assert.equal(stood.status, "done")

      const fromOther = yield* callsFrom(f, other.id)(sayingWhereIssueStands(1, IssueDone.make({})))

      const ordinary = yield* f.start()

      const fromOrdinary = yield* f.pastTheHost(ordinary.id, "file_issue", {
        title: "Greet in German",
        description: "Say hallo, not hello.",
      })

      assert.deepStrictEqual(
        [fromOther, fromOrdinary],
        [
          {
            status: "failed",
            text: "You have no Issue 1. A Lead reaches only the Issues it filed itself.",
          },
          {
            status: "failed",
            text: "Only a Lead has Issues, and you aren't one. A Lead is a Thread the user starts as one from Threads.",
          },
        ],
      )
      assert.deepStrictEqual(
        (yield* issuesWhere(f, () => true)).map(
          ({ leadId, number, title, description, standing }) => ({
            leadId,
            number,
            title,
            description,
            asked: Predicate.isTagged(standing, "NeedsYou") && {
              threadId: standing.threadId,
              decision: standing.decision,
            },
          }),
        ),
        [
          {
            leadId: lead.id,
            number: 1,
            title: "Greet in French",
            description: "Say bonjour, not hello.",
            asked: { threadId: lead.id, decision: asks("Pick a greeting").decision },
          },
        ],
      )
    }),
  )

  it.live("name the Issue each Thread their Lead starts works on", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)
      yield* fromLead(filing("Greet in French"))

      const created = yield* fromLead(glassCall("create_thread", forIssue("Say bonjour", 1)))
      const unnamed = yield* fromLead(glassCall("create_thread", thisDevice("Say hi")))
      const unknown = yield* fromLead(glassCall("create_thread", forIssue("Say hi", 2)))
      const ordinary = yield* f.start(glassCall("create_thread", forIssue("Say hi", 1)))
      const [fromOrdinary] = callsIn(yield* f.transcript(ordinary.id, callsSettled(1)))

      const thread = createdBy(created)
      assert.deepStrictEqual([thread.startedBy, thread.issue], [lead.id, 1])
      assert.deepStrictEqual(
        [unnamed, unknown, calledBy(fromOrdinary)].map(({ text }) => text),
        [
          "Name the Issue this Thread works on. File one with file_issue first if it has none.",
          "You have no Issue 2. A Lead reaches only the Issues it filed itself.",
          "Only a Lead creates a Thread for an Issue, so leave the issue out.",
        ],
      )
      assert.deepStrictEqual(
        (yield* f.threads).flatMap(({ id, issue }) => (id === thread.id ? [issue] : [])),
        [1],
      )
    }),
  )

  it.live("settle a Thread with no PR once its Issue is done, until it is brought back", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)
      yield* fromLead(filing("Find where the greeting is built"))

      const thread = createdBy(yield* fromLead(glassCall("create_thread", forIssue("Say hi", 1))))

      yield* f.transcript(thread.id, settled(1))

      assert.notInclude(yield* settledWhen(f.client, () => true), thread.id)

      yield* fromLead(sayingWhereIssueStands(1, IssueDone.make({})))

      assert.include(yield* settledWhen(f.client, (ids) => ids.includes(thread.id)), thread.id)

      yield* f.client.BringBackThread({ threadId: thread.id })

      assert.notInclude(yield* settledWhen(f.client, (ids) => !ids.includes(thread.id)), thread.id)
    }),
  )

  it.live("stay where their Lead put them when a Thread's PR merges", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)
      yield* fromLead(filing("Greet in French"))

      const thread = createdBy(
        yield* fromLead(glassCall("create_thread", forIssue("hold:child", 1))),
      )

      yield* f.transcript(thread.id, holding)

      const pullRequest = f.github.seedPullRequest({
        owner: "glass-demo",
        repo: "greeter",
        author: VIEWER.login,
        number: 7,
        headBranch: thread.branch!,
        base: { sha: "b0", files: {} },
        head: { sha: "h7", files: {} },
      })

      yield* f.release("child")
      yield* f.transcript(thread.id, settled(1))
      yield* until(
        f.client.WatchThreadPullRequests().pipe(listValues),
        (listed) => listed.length === 1,
      )

      pullRequest.edit({ state: "MERGED" })
      yield* f.client.ListPullRequests()
      yield* until(
        f.client.WatchThreadPullRequests().pipe(listValues),
        (listed: ReadonlyArray<ThreadPullRequest>) =>
          listed.every(({ state }) => Predicate.isTagged(state, "Merged")),
      )

      yield* settledWhen(f.client, (ids) => ids.includes(thread.id))
      assert.deepStrictEqual(
        (yield* issuesWhere(f, () => true)).map(({ standing }) => standing),
        [IssueInProgress.make({})],
      )
    }),
  )

  it.live("keep the PRs of their Threads once those Threads are removed", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)
      yield* fromLead(filing("Greet in French"))
      yield* fromLead(filing("Greet in German"))
      const { thread, pullRequest } = yield* issuePullRequestFor(f, fromLead, 1, 7)
      yield* fromLead(sayingWhereIssueStands(1, IssueDone.make({})))

      const before = yield* issuesWhere(f, () => true)

      pullRequest.edit({ state: "MERGED" })
      yield* f.client.ListPullRequests()
      yield* settledWhen(f.client, (ids) => ids.includes(thread.id))

      const { removed } = yield* f.client.RemoveSettledThreads({
        threadIds: [thread.id],
        force: true,
      })

      assert.deepStrictEqual(removed, [thread.id])

      const restarted = yield* f.restart
      const after = kept(yield* until(restarted.WatchIssues().pipe(listValues)))

      assert.deepStrictEqual(
        after.map(({ pullRequests }) => pullRequests),
        [["glass-demo/greeter#7"], []],
      )
      assert.deepStrictEqual(after, kept(before))
    }),
  )

  it.live("name a PR as ready only at a head commit Glass can match", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)
      yield* fromLead(filing("Greet in French"))
      yield* fromLead(filing("Greet in German"))
      const head = "7".repeat(40)
      const newer = "8".repeat(40)

      const { pullRequest } = yield* issuePullRequestFor(f, fromLead, 1, 7, {
        head: { sha: head, files: {} },
      })

      const ref = new PullRequestRef(pullRequest)

      const naming = (number: number, commit: string) =>
        fromLead(
          sayingWhereIssueStands(
            number,
            IssueInProgress.make({
              ready: { pullRequest: ref, head: commit, mergeFinishesIssue: false },
            }),
          ),
        )

      const standing = issuesWhere(f, () => true).pipe(
        Effect.map((issues) => issues.find(({ number }) => number === 1)?.standing),
      )

      const named = decodeStood(yield* naming(1, head))
      assert.isUndefined(named.note)
      assert.deepStrictEqual(
        yield* standing,
        IssueInProgress.make({ ready: { pullRequest: ref, head, mergeFinishesIssue: false } }),
      )

      const shortened = yield* naming(1, newer.slice(0, 7))
      assert.equal(shortened.status, "failed")
      assert.include(shortened.text, "isn't a full commit")

      const notItsOwn = yield* callsFrom(
        f,
        (yield* f.startLead("The docs.")).id,
      )(
        sayingWhereIssueStands(
          1,
          IssueInProgress.make({ ready: { pullRequest: ref, head, mergeFinishesIssue: false } }),
        ),
      )

      assert.equal(notItsOwn.status, "failed")
      assert.include(notItsOwn.text, "isn't the PR of any Thread you started")

      const readyInList = fromLead(glassCall("list_threads", {})).pipe(
        Effect.map(
          (listed) =>
            decodeListed(listed)
              .threads.flatMap(({ issues }) => issues ?? [])
              .find(({ number }) => number === 1)?.readyPullRequest,
        ),
      )

      assert.deepStrictEqual(yield* readyInList, ref)

      const unmatched = decodeStood(yield* naming(1, newer))
      assert.include(
        unmatched.note,
        `the head commit Glass last read is ${head}, and you named ${newer}`,
      )
      assert.isUndefined(yield* readyInList)

      yield* fromLead(sayingWhereIssueStands(1, IssueInProgress.make({})))
      assert.deepStrictEqual(yield* standing, IssueInProgress.make({}))

      pullRequest.edit({ state: "MERGED" })
      yield* f.client.ListPullRequests()
      yield* until(f.client.WatchThreadPullRequests().pipe(listValues), (listed) =>
        listed.every(({ state }) => Predicate.isTagged(state, "Merged")),
      )

      const merged = yield* naming(1, head)
      assert.equal(merged.status, "failed")
      assert.include(merged.text, "has already merged")
      assert.deepStrictEqual(yield* standing, IssueInProgress.make({}))
    }),
  )

  it.live("can wait for another Issue until it is Done, but never for themselves", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)
      yield* fromLead(filing("Pick a tone"))
      yield* fromLead(filing("Greet in French"))
      yield* fromLead(filing("Greet in German"))

      const waiting = (number: number, waitsFor: number) =>
        fromLead(sayingWhereIssueStands(number, IssueInProgress.make({ waitsFor })))

      const awaitedInList = fromLead(glassCall("list_threads", {})).pipe(
        Effect.map((listed) =>
          decodeListed(listed)
            .threads.flatMap(({ issues }) => issues ?? [])
            .map(({ waitsFor }) => waitsFor),
        ),
      )

      assert.equal((yield* waiting(2, 1)).status, "done")
      assert.equal((yield* waiting(3, 2)).status, "done")
      assert.deepStrictEqual(yield* awaitedInList, [undefined, 1, 2])

      assert.include((yield* waiting(1, 1)).text, "wait for itself")
      assert.include((yield* waiting(1, 3)).text, "wait for itself")
      assert.include((yield* waiting(1, 9)).text, "You have no Issue 9")

      const done = decodeStood(yield* fromLead(sayingWhereIssueStands(1, IssueDone.make({}))))
      assert.equal(done.note, "Waited for this one, so go on now: Issue 2.")
      assert.deepStrictEqual(yield* awaitedInList, [undefined, undefined, 2])
      assert.include((yield* waiting(3, 1)).text, "already Done")
      assert.include((yield* waiting(1, 3)).text, "wait for itself")
    }),
  )

  it.live("are listed with their Lead in list_threads, with what each needs", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)

      yield* fromLead(filing("Greet in French"))
      yield* fromLead(filing("Greet in German"))
      yield* fromLead(sayingWhereIssueStands(2, asks("Pick a greeting", ["Hallo", "Guten Tag"])))
      const ordinary = yield* f.start()

      const listed = decodeListed(yield* fromLead(glassCall("list_threads", {})))

      const issuesOf = (threadId: string) =>
        listed.threads.find(({ thread }) => thread.id === threadId)?.issues

      assert.deepStrictEqual(
        issuesOf(lead.id)?.map(({ number, title, standing, needsYou, questions }) => ({
          number,
          title,
          standing,
          needsYou,
          questions,
        })),
        [
          {
            number: 1,
            title: "Greet in French",
            standing: "InProgress",
            needsYou: undefined,
            questions: undefined,
          },
          {
            number: 2,
            title: "Greet in German",
            standing: "NeedsYou",
            needsYou: "Pick a greeting",
            questions: [{ ask: "Pick a greeting", options: ["Hallo", "Guten Tag"] }],
          },
        ],
      )
      assert.isUndefined(issuesOf(ordinary.id))
    }),
  )

  it.live("settle the Thread that wrote their plan once the user approves it", () =>
    Effect.gen(function* () {
      const { f, lead, thread } = yield* leadWithAThread()
      const fromThread = callsFrom(f, thread.id)
      yield* fromThread(glassCall("save_glass_doc", { name: "french-plan", text: "The plan." }))
      yield* fromThread(presentingPlan("french-plan"))
      const [presented] = yield* issuesWhere(f, ([issue]) => issue?.standing._tag === "NeedsYou")

      yield* f.client.AnswerIssue({
        leadId: lead.id,
        number: 1,
        askedAt: presented!.changedAt,
        messageId: crypto.randomUUID(),
        message: "I approve the plan.",
      })

      assert.deepStrictEqual(yield* settledWhen(f.client, (ids) => ids.length > 0), [thread.id])
      const [answered] = yield* issuesWhere(f, () => true)
      assert.deepStrictEqual(answered?.standing, IssueInProgress.make({}))
    }),
  )

  it.live("ask about a Visualization only once it was shown", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)
      yield* fromLead(filing("Greet in French"))

      const unknown = yield* fromLead(askingAbout("nowhere"))
      assert.equal(unknown.status, "failed")
      assert.include(unknown.text, 'no Visualization "nowhere"')

      const { visualization } = decodeShown(
        yield* fromLead(
          glassCall("show_visualization", { title: "Greetings", html: "<!doctype html><p>Hi</p>" }),
        ),
      )

      const stood = yield* fromLead(askingAbout(visualization.id))
      assert.equal(stood.status, "done", stood.text)
    }),
  )

  it.live("take a plan only from a Thread on the Issue, and never over another question", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, thread } = yield* leadWithAThread()
      const fromThread = callsFrom(f, thread.id)

      const missing = yield* fromThread(presentingPlan("french-plan"))
      assert.include(missing.text, 'There\'s no Doc named "french-plan"')

      yield* fromThread(glassCall("save_glass_doc", { name: "french-plan", text: "The plan." }))
      yield* fromThread(presentingPlan("french-plan"))

      const [presented] = yield* issuesWhere(f, ([issue]) => issue?.standing._tag === "NeedsYou")

      const asked = Predicate.isTagged(presented?.standing, "NeedsYou")
        ? presented.standing
        : undefined

      assert.deepInclude(asked, { threadId: thread.id, planDoc: "french-plan" })

      const again = yield* fromThread(presentingPlan("french-plan", "Say salut."))
      assert.equal(again.status, "done", again.text)
      assert.include(again.text, '"changed":[]')

      const asksMore = yield* fromThread(presentingPlan("french-plan", "Say salut.", "Hello?"))
      assert.include(asksMore.text, '"changed":["Hello?"]')

      const stale = yield* f.client
        .AnswerIssue({
          leadId: lead.id,
          number: 1,
          askedAt: presented!.changedAt,
          messageId: crypto.randomUUID(),
          message: "I approve the plan.",
        })
        .pipe(Effect.flip)

      assert.include(stale.message, "The questions changed")

      yield* fromLead(sayingWhereIssueStands(1, asks("Pick a greeting")))
      const overLead = yield* fromThread(presentingPlan("french-plan"))
      assert.include(overLead.text, "already waits on the user for something else")

      yield* fromLead(sayingWhereIssueStands(1, IssueDone.make({})))
      const overDone = yield* fromThread(presentingPlan("french-plan"))
      assert.include(overDone.text, "Issue 1 is already Done")

      const fromTheLead = yield* callsFrom(
        f,
        (yield* f.startLead("The docs.")).id,
      )(presentingPlan("french-plan"))

      assert.include(fromTheLead.text, "Only a Thread that a Lead started on an Issue")
    }),
  )
})
