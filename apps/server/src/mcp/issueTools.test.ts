import { assert, describe, it } from "@effect/vitest"
import {
  Issue,
  IssueDone,
  IssueInProgress,
  IssueNeedsYou,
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
  type Fixture,
  forIssue,
  glassCall,
  askingToMerge,
  holding,
  sayingWhereIssueStands,
  settled,
  thisDevice,
  threadsFixture,
} from "../../test/threadsFixture"
import { watchSettledIds } from "../../test/standings"
import { until } from "../../test/until"

const decodeIssue = decodeCall(Schema.Struct({ issue: Issue }))

const issuesWhere = (f: Fixture, arrived: (issues: ReadonlyArray<Issue>) => boolean) =>
  until(f.client.WatchIssues().pipe(listValues), arrived)

const settledIds = (f: Fixture, arrived: (ids: ReadonlyArray<string>) => boolean) =>
  until(watchSettledIds(f.client), arrived)

const greeterPullRequest = { owner: "glass-demo", repo: "greeter", number: 7 }

const kept = (issues: ReadonlyArray<Issue>) =>
  issues
    .map(({ number, changedAt, pullRequests }) => ({
      number,
      changedAt,
      pullRequests: pullRequests.map(referenceText),
    }))
    .toSorted((a, b) => a.number - b.number)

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

      const stood = yield* fromLead(
        sayingWhereIssueStands(1, IssueNeedsYou.make({ what: "merge #7" })),
      )

      assert.equal(stood.status, "done")

      const fromOther = yield* callsFrom(f, other.id)(sayingWhereIssueStands(1, IssueDone.make({})))

      const ordinary = yield* f.start(filing("Greet in German"))
      const [fromOrdinary] = callsIn(yield* f.transcript(ordinary.id, callsSettled(1)))

      assert.deepStrictEqual(
        [fromOther, calledBy(fromOrdinary)],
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
            standing,
          }),
        ),
        [
          {
            leadId: lead.id,
            number: 1,
            title: "Greet in French",
            description: "Say bonjour, not hello.",
            standing: IssueNeedsYou.make({ what: "merge #7" }),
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

      assert.notInclude(yield* settledIds(f, () => true), thread.id)

      yield* fromLead(sayingWhereIssueStands(1, IssueDone.make({})))

      assert.include(yield* settledIds(f, (ids) => ids.includes(thread.id)), thread.id)

      yield* f.client.BringBackThread({ threadId: thread.id })

      assert.notInclude(yield* settledIds(f, (ids) => !ids.includes(thread.id)), thread.id)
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

      yield* settledIds(f, (ids) => ids.includes(thread.id))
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
      yield* settledIds(f, (ids) => ids.includes(thread.id))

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

  it.live(
    "refuse a merge ask for a PR none of the Issue's Threads opened, or at a Revision that isn't current",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
        const lead = yield* f.startLead("The greeting.")
        const fromLead = callsFrom(f, lead.id)
        yield* fromLead(filing("Greet in French"))
        yield* fromLead(filing("Greet in German"))
        yield* issuePullRequestFor(f, fromLead, 1, 7)

        assert.deepStrictEqual(
          [
            yield* fromLead(askingToMerge(2, greeterPullRequest, { base: "b0", head: "h7" })),
            yield* fromLead(askingToMerge(1, greeterPullRequest, { base: "b0", head: "h6" })),
          ],
          [
            {
              status: "failed",
              text: "glass-demo/greeter#7 isn't the Thread's PR of any Thread working on Issue 2. Ask for a merge only of a PR one of the Issue's Threads opened.",
            },
            {
              status: "failed",
              text: "The Revision with base b0 and head h6 isn't glass-demo/greeter#7's current one, which has base b0 and head h7. Read the PR at its current Revision, and ask again if it still needs merging.",
            },
          ],
        )
        assert.deepStrictEqual(
          (yield* issuesWhere(f, () => true)).map(({ standing }) => standing),
          [IssueInProgress.make({}), IssueInProgress.make({})],
        )
      }),
  )
})
