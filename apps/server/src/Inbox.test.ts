import { assert, describe, it } from "@effect/vitest"
import {
  AllowRequest,
  AnswerQuestion,
  isWaiting,
  type InboxItems,
  IssueDone,
  IssueInProgress,
  IssueNeedsYou,
  Merge,
  MergeWhenReady,
  Revision,
  listValues,
  sameReference,
} from "@glass/contracts"
import { Deferred, Effect, Predicate, Ref, Stream } from "effect"
import {
  callsFrom,
  callsIn,
  createdBy,
  createdIn,
  filing,
  type Fixture,
  forIssue,
  glassCall,
  askingToMerge,
  holding,
  sayingWhereIssueStands,
  settled,
  threadsFixture,
} from "../test/threadsFixture"
import { type FakePullRequest, type FakePullRequestSeed, VIEWER } from "../test/fakePullRequest"
import { startBackend } from "../test/harness"
import { inboxWhen, issueItem, requestsOf, threadItem } from "../test/inboxWhen"
import { issuePullRequestFor } from "../test/threadWithPullRequest"
import { until } from "../test/until"

type Client = Effect.Success<ReturnType<typeof startBackend>>["client"]

const current = (client: Client) => inboxWhen(client, () => true)

const finishedOf = (items: InboxItems, threadId: string) =>
  threadItem(items, threadId)?.reasons.flatMap((reason) =>
    Predicate.isTagged(reason, "TurnFinished") ? [reason] : [],
  )[0]

const onlyFinished = (threadId: string) => (items: InboxItems) =>
  threadItem(items, threadId)
    ?.reasons.map(({ _tag }) => _tag)
    .join() === "TurnFinished"

it.live(
  "keeps a permission in the Inbox until answered and leaves the completed turn in Threads",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.start("Please ask permission")

      const [turn] = yield* f.transcript(thread.id, (turns) =>
        turns.some(({ parts }) => parts.some(isWaiting)),
      )

      const listed = yield* inboxWhen(
        f.client,
        (items) => threadItem(items, thread.id) !== undefined,
      )

      assert.strictEqual(threadItem(listed, thread.id)?.thread.name, thread.name)
      assert.deepStrictEqual(requestsOf(listed, thread.id), turn?.parts.filter(isWaiting))
      const [request] = requestsOf(listed, thread.id)
      assert.strictEqual(request?._tag, "PermissionRequest")

      yield* f.client.AnswerRequest({
        threadId: thread.id,
        requestId: request?.requestId ?? "",
        answer: AllowRequest.make({}),
      })

      yield* f.transcript(thread.id, settled(1))
      yield* inboxWhen(f.client, (items) => threadItem(items, thread.id) === undefined)
    }),
)

it.live("lists a Sandbox Thread still waiting when Glass opens again", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* f.startSandbox("Please ask permission")
    yield* inboxWhen(f.client, (items) => threadItem(items, thread.id) !== undefined)

    yield* f.quit
    const relaunched = yield* f.restart

    assert.strictEqual(requestsOf(yield* current(relaunched), thread.id).length, 1)
  }),
)

it.live("lists the Global chat while its own Question waits, until the user answers it", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.SendGlobalMessage({
      message: "Please ask a question",
      images: [],
      context: null,
    })

    const listed = yield* inboxWhen(f.client, (items) =>
      items.some(Predicate.isTagged("GlobalChat")),
    )

    const asked = listed.flatMap((item) =>
      Predicate.isTagged(item, "GlobalChat") ? [item] : [],
    )[0]

    assert.strictEqual(listed[0], asked)
    const [question] = asked?.requests ?? []
    assert.strictEqual(question?._tag, "Question")

    yield* f.client.AnswerGlobalRequest({
      requestId: question?.requestId ?? "",
      answer: AnswerQuestion.make({ answers: [{ chosen: [], text: "Only source files" }] }),
    })

    yield* inboxWhen(f.client, (items) => !items.some(Predicate.isTagged("GlobalChat")))
  }),
)

const creating = (message: string) => glassCall("create_thread", forIssue(message, 1))

const issuesListed = (items: InboxItems) =>
  items
    .flatMap((item) => (Predicate.isTagged(item, "Issue") ? [item] : []))
    .map(({ lead, number, title, reason }) => ({
      lead: lead.id,
      number,
      title,
      reason: Predicate.isTagged(reason, "NeedsYou") ? reason.what : reason._tag,
    }))

const stalled = (leadId: string) => (items: InboxItems) =>
  issuesListed(items).some(({ lead, reason }) => lead === leadId && reason === "Stalled")

const notStalled = (leadId: string) => Predicate.not(stalled(leadId))

const answerQuestion = (f: Fixture, threadId: string, items: InboxItems) => {
  const [question] = requestsOf(items, threadId)
  assert.strictEqual(question?._tag, "Question")

  return f.client.AnswerRequest({
    threadId,
    requestId: question?.requestId ?? "",
    answer: AnswerQuestion.make({ answers: [{ chosen: [], text: "Only source files" }] }),
  })
}

describe("Leads in the Inbox", () => {
  it.live(
    "lists each Issue that needs the user across Leads, as Stalled once its Lead says it is in progress, and neither once it is done",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const greeting = yield* f.startLead("The greeting.")
        const docs = yield* f.startLead("The docs.")
        const fromGreeting = callsFrom(f, greeting.id)
        const fromDocs = callsFrom(f, docs.id)
        yield* fromGreeting(filing("Greet in French"))
        yield* fromGreeting(sayingWhereIssueStands(1, IssueNeedsYou.make({ what: "merge #7" })))
        yield* fromDocs(filing("Document the greeting"))
        yield* fromDocs(sayingWhereIssueStands(1, IssueNeedsYou.make({ what: "Ready for review" })))

        const listed = yield* inboxWhen(
          f.client,
          (items) => issuesListed(items).filter(({ reason }) => reason !== "Stalled").length === 2,
        )

        assert.sameDeepMembers(issuesListed(listed), [
          { lead: greeting.id, number: 1, title: "Greet in French", reason: "merge #7" },
          { lead: docs.id, number: 1, title: "Document the greeting", reason: "Ready for review" },
        ])

        yield* fromGreeting(sayingWhereIssueStands(1, IssueInProgress.make({})))

        const inProgress = yield* inboxWhen(f.client, stalled(greeting.id))

        assert.sameDeepMembers(issuesListed(inProgress), [
          { lead: greeting.id, number: 1, title: "Greet in French", reason: "Stalled" },
          { lead: docs.id, number: 1, title: "Document the greeting", reason: "Ready for review" },
        ])

        yield* fromGreeting(sayingWhereIssueStands(1, IssueDone.make({})))
        yield* fromDocs(sayingWhereIssueStands(1, IssueDone.make({})))

        yield* inboxWhen(f.client, (items) => issuesListed(items).length === 0)
      }),
  )

  it.live("leaves out what a Lead's Threads finish or fail, but lists their Questions", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)
      yield* fromLead(filing("Greet in French"))
      const asking = createdBy(yield* fromLead(creating("Say hi")))
      yield* f.transcript(asking.id, settled(1))
      yield* f.send(
        lead.id,
        `${creating("fail:No such folder")}
hold:lead`,
      )
      const failing = createdIn(callsIn(yield* f.transcript(lead.id, holding)).at(-1))

      yield* f.send(asking.id, "Please ask a question")

      const waiting = yield* inboxWhen(f.client, (items) => requestsOf(items, asking.id).length > 0)

      yield* answerQuestion(f, asking.id, waiting)
      yield* f.transcript(asking.id, settled(2))
      yield* f.transcript(failing.id, settled(1))
      const listed = yield* current(f.client)

      assert.isUndefined(threadItem(listed, asking.id))
      assert.isUndefined(threadItem(listed, failing.id))
      yield* f.release("lead")
    }),
  )

  it.live("leaves out a Lead's own finished Turn, but lists its failed Turn and its Question", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      yield* f.send(lead.id, "Please ask a question")

      const waiting = yield* inboxWhen(f.client, (items) => requestsOf(items, lead.id).length > 0)

      yield* answerQuestion(f, lead.id, waiting)
      yield* f.transcript(lead.id, settled(1))
      const finished = yield* current(f.client)
      assert.isUndefined(threadItem(finished, lead.id))

      yield* f.send(lead.id, "fail:The model is gone")

      const failed = yield* inboxWhen(f.client, onlyFinished(lead.id))
      assert.strictEqual(finishedOf(failed, lead.id)?.ended.ending._tag, "Failed")
    }),
  )

  it.live(
    "isn't Stalled while its Thread works, nor once the Thread finishes until its Lead's Update has run",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const lead = yield* f.startLead("The greeting.")
        yield* callsFrom(f, lead.id)(filing("Greet in French"))
        yield* f.send(lead.id, `${creating("hold:work")}\nduring-update:hold:update`)
        const working = createdIn(callsIn(yield* f.transcript(lead.id, settled(2))).at(-1))
        yield* f.transcript(working.id, holding)
        yield* inboxWhen(f.client, notStalled(lead.id))

        const seen = yield* Ref.make<ReadonlyArray<InboxItems>>([])
        const watching = yield* Deferred.make<void>()

        yield* f.client.WatchInbox().pipe(
          Stream.runForEach((items) =>
            Ref.update(seen, (all) => [...all, items]).pipe(
              Effect.andThen(Deferred.succeed(watching, undefined)),
            ),
          ),
          Effect.forkScoped,
        )

        yield* Deferred.await(watching)
        yield* f.release("work")
        yield* f.transcript(lead.id, (turns) => turns.length === 3 && holding(turns.slice(-1)))
        yield* inboxWhen(f.client, notStalled(lead.id))

        assert.isFalse((yield* Ref.get(seen)).some(stalled(lead.id)))

        yield* f.release("update")
        yield* inboxWhen(f.client, stalled(lead.id))
      }),
  )

  it.live("updates checks on a Lead’s merge request without adding a separate PR", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, pr } = yield* leadWithReadyPullRequest()

      assert.strictEqual((yield* fromLead(askingToMergeAtHead(pr))).status, "done")

      const folded = yield* inboxWhen(f.client, (items) => mergeAskOf(items, lead.id) !== null)

      const asked = mergeAskOf(folded, lead.id)
      assert.deepStrictEqual(
        [asked?.pullRequest.checks, asked?.revision],
        ["passing", new Revision({ base: "b0", head: "h7" })],
      )

      pr.checks = "FAILURE"
      yield* f.client.ListPullRequests()

      const failing = yield* inboxWhen(
        f.client,
        (items) => mergeAskOf(items, lead.id)?.pullRequest.checks === "failing",
      )

      assert.strictEqual(mergeAskOf(failing, lead.id)?.pullRequest.checks, "failing")
    }),
  )

  it.live("hides a merge request while its Thread works, but not a decision the Issue needs", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, thread, pr } = yield* leadWithReadyPullRequest()
      yield* fromLead(filing("Pick a greeting"))
      yield* fromLead(sayingWhereIssueStands(2, IssueNeedsYou.make({ what: "Pick a name" })))
      yield* fromLead(askingToMergeAtHead(pr))

      const needs = (...expected: ReadonlyArray<string>) =>
        inboxWhen(
          f.client,
          (items) =>
            issuesListed(items)
              .filter(({ lead: id }) => id === lead.id)
              .map(({ reason }) => reason)
              .toSorted()
              .join() === expected.join(),
        )

      yield* needs("Pick a name", "merge #7")

      yield* f.send(thread.id, "hold:changes")
      yield* f.transcript(thread.id, holding)
      yield* needs("Pick a name")

      yield* f.release("changes")
      yield* f.transcript(thread.id, settled(2))
      yield* needs("Pick a name", "merge #7")
    }),
  )

  it.live("withdraws a closed merge request and tells the Lead why", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, pr } = yield* leadWithReadyPullRequest()
      yield* fromLead(askingToMergeAtHead(pr))
      yield* inboxWhen(f.client, (items) => mergeAskOf(items, lead.id) !== null)
      pr.edit({ state: "CLOSED" })
      yield* f.client.ListPullRequests()
      yield* f.transcript(lead.id, (turns) =>
        turns.some(
          ({ context, ended }) =>
            Predicate.isTagged(context, "Update") &&
            context.mergeReviews?.some((review) => review.closed) === true &&
            ended !== null,
        ),
      )
      yield* inboxWhen(f.client, (items) => {
        const reason = issueItem(items, lead.id)?.reason

        return Predicate.isTagged(reason, "Stalled") && reason.review?.closed === true
      })
    }),
  )

  it.live("marks the Issue done as soon as Glass merges its PR, and still tells the Lead", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, pr } = yield* leadWithReadyPullRequest()
      yield* fromLead(askingToMergeAtHead(pr))
      const asked = yield* inboxWhen(f.client, (items) => mergeAskOf(items, lead.id) !== null)
      const ask = mergeAskOf(asked, lead.id)!

      yield* f.client.MergePullRequest({
        pullRequestId: ask.pullRequestId,
        pullRequest: ask.pullRequest.ref,
        revision: ask.revision,
        action: Merge.make({ method: "squash" }),
      })

      assert.strictEqual(yield* standingOfFirst(f.client), "Done")

      yield* f.transcript(lead.id, (turns) =>
        turns.some(
          ({ context }) =>
            Predicate.isTagged(context, "Update") &&
            context.subscriptions.some(({ events }) =>
              events.some(({ event }) => Predicate.isTagged(event, "ThreadPullRequestMerged")),
            ),
        ),
      )
    }),
  )

  it.live("keeps the Issue waiting under auto-merge until GitHub merges its PR", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, pr } = yield* leadWithReadyPullRequest({
        mergeStateStatus: "BLOCKED",
      })

      yield* fromLead(askingToMergeAtHead(pr))
      const asked = yield* inboxWhen(f.client, (items) => mergeAskOf(items, lead.id) !== null)
      const ask = mergeAskOf(asked, lead.id)!

      yield* f.client.MergePullRequest({
        pullRequestId: ask.pullRequestId,
        pullRequest: ask.pullRequest.ref,
        revision: ask.revision,
        action: MergeWhenReady.make({ method: "squash" }),
      })

      assert.isTrue(pr.autoMerge)
      assert.strictEqual(yield* standingOfFirst(f.client), "NeedsYou")

      pr.edit({ state: "MERGED" })
      yield* f.client.ListPullRequests()
      yield* inboxWhen(f.client, (items) => issuesListed(items).length === 0)
    }),
  )

  it.live(
    "returns a changed PR to its Lead, merges at the asked Revision, and marks the Issue done and keeps the PR once it merges, even a PR opened before its Thread",
    () =>
      Effect.gen(function* () {
        const { f, lead, fromLead, pr } = yield* leadWithReadyPullRequest({
          createdAt: "2000-01-01T00:00:00Z",
        })

        yield* fromLead(askingToMergeAtHead(pr))
        const asked = yield* inboxWhen(f.client, (items) => mergeAskOf(items, lead.id) !== null)
        const stale = mergeAskOf(asked, lead.id)!

        pr.push({ head: { sha: "h8", files: {} } })
        yield* f.client.ListPullRequests()

        const requests = yield* f.transcript(lead.id, (turns) =>
          turns.some(
            ({ context, ended }) =>
              Predicate.isTagged(context, "Update") &&
              context.mergeReviews?.some(
                (review) => review.number === 1 && review.revision.head === "h8",
              ) === true &&
              ended !== null,
          ),
        )

        assert.strictEqual(
          requests.filter(
            ({ context }) =>
              Predicate.isTagged(context, "Update") && context.mergeReviews !== undefined,
          ).length,
          1,
        )
        yield* inboxWhen(f.client, (items) =>
          Predicate.isTagged(issueItem(items, lead.id)?.reason, "Stalled"),
        )

        const refused = yield* f.client
          .MergePullRequest({
            pullRequestId: stale.pullRequestId,
            pullRequest: stale.pullRequest.ref,
            revision: stale.revision,
            action: Merge.make({ method: "squash" }),
          })
          .pipe(Effect.flip)

        assert.strictEqual(refused._tag, "StaleRevision")

        yield* fromLead(askingToMergeAtHead(pr))

        const askedAgain = yield* inboxWhen(
          f.client,
          (items) => mergeAskOf(items, lead.id)?.revision.head === "h8",
        )

        const ask = mergeAskOf(askedAgain, lead.id)!
        assert.strictEqual(ask.revision.head, "h8")

        yield* f.client.MergePullRequest({
          pullRequestId: ask.pullRequestId,
          pullRequest: ask.pullRequest.ref,
          revision: ask.revision,
          action: Merge.make({ method: "squash" }),
        })

        yield* until(f.client.WatchIssues().pipe(listValues), (listed) =>
          listed.some(
            ({ number, standing, pullRequests }) =>
              number === 1 &&
              Predicate.isTagged(standing, "Done") &&
              pullRequests.some((kept) => sameReference(kept, ask.pullRequest.ref)),
          ),
        )

        yield* inboxWhen(f.client, (items) => issuesListed(items).length === 0)
      }),
  )
})

const standingOfFirst = (client: Client) =>
  until(client.WatchIssues().pipe(listValues), (listed) => listed.length > 0).pipe(
    Effect.map((listed) => listed.find(({ number }) => number === 1)?.standing._tag),
  )

const leadWithReadyPullRequest = Effect.fnUntraced(function* (
  seed: Partial<FakePullRequestSeed> = {},
) {
  const f = yield* threadsFixture
  yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
  const lead = yield* f.startLead("The greeting.")
  const fromLead = callsFrom(f, lead.id)
  yield* fromLead(filing("Greet in French"))

  const { thread, pullRequest } = yield* issuePullRequestFor(f, fromLead, 1, 7, {
    author: VIEWER.login,
    checks: "SUCCESS",
    ...seed,
  })

  pullRequest.addReview({ author: "mona", state: "APPROVED" })
  yield* f.client.ListPullRequests()

  return { f, lead, fromLead, thread, pr: pullRequest }
})

const mergeAskOf = (items: InboxItems, leadId: string) => issueItem(items, leadId)?.merge ?? null

const askingToMergeAtHead = (pr: FakePullRequest) =>
  askingToMerge(1, pr, { base: pr.base.sha, head: pr.head.sha })
