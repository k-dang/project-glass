import { randomUUID } from "node:crypto"
import { assert, describe, it } from "@effect/vitest"
import {
  decisionSummary,
  AllowRequest,
  AnswerQuestion,
  isWaiting,
  NeedsYouIssue,
  type NeedsYouItems,
  IssueDone,
  IssueInProgress,
} from "@glass/contracts"
import { DateTime, Deferred, Effect, Predicate, Ref, Schema, Stream } from "effect"
import {
  callsFrom,
  callsIn,
  createdBy,
  createdIn,
  filing,
  type Fixture,
  forIssue,
  glassCall,
  globalTurns,
  holding,
  sayingWhereIssueStands,
  settled,
  threadsFixture,
} from "../test/threadsFixture"
import { startBackend } from "../test/harness"
import { asks } from "../test/asks"
import { listsUnfinished, needsYouWhen, requestsOf, threadItem } from "../test/needsYouWhen"

type Client = Effect.Success<ReturnType<typeof startBackend>>["client"]

const current = (client: Client) => needsYouWhen(client, () => true)

it.live("lists a permission until answered and leaves the completed turn in Threads", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* f.start("Please ask permission")

    const [turn] = yield* f.transcript(thread.id, (turns) =>
      turns.some(({ parts }) => parts.some(isWaiting)),
    )

    const listed = yield* needsYouWhen(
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
    yield* needsYouWhen(f.client, (items) => threadItem(items, thread.id) === undefined)
  }),
)

it.live("lists a Thread whose Turn failed until it is Settled, but not one the user stopped", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const stopped = yield* f.start("hold:reply")
    yield* f.transcript(stopped.id, holding)
    yield* f.client.StopTurn({ threadId: stopped.id })
    yield* f.transcript(stopped.id, settled(1))
    const failed = yield* f.start("fail:The model is gone")

    const listed = yield* needsYouWhen(f.client, listsUnfinished(failed.id))
    assert.isUndefined(threadItem(listed, stopped.id))

    yield* f.client.SettleThread({ threadId: failed.id })
    yield* needsYouWhen(f.client, (items) => threadItem(items, failed.id) === undefined)
  }),
)

it.live("lists a Thread whose Turn failed again once the user marks it unread", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const failed = yield* f.start("fail:The model is gone")
    const item = threadItem(yield* needsYouWhen(f.client, listsUnfinished(failed.id)), failed.id)

    assert.isDefined(item)
    yield* f.client.MarkTurnSeen({ threadId: failed.id, endedAt: item.since })
    yield* needsYouWhen(f.client, (items) => threadItem(items, failed.id) === undefined)

    yield* f.client.MarkTurnUnseen({ threadId: failed.id })
    yield* needsYouWhen(f.client, listsUnfinished(failed.id))
  }),
)

it.live("lists a Sandbox Thread still waiting when Glass opens again", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* f.startSandbox("Please ask permission")
    yield* needsYouWhen(f.client, (items) => threadItem(items, thread.id) !== undefined)

    yield* f.quit
    const relaunched = yield* f.restart

    assert.strictEqual(requestsOf(yield* current(relaunched), thread.id).length, 1)
  }),
)

it.live("lists the Global chat while its own Question waits, until the user answers it", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.SendGlobalMessage({
      messageId: randomUUID(),
      message: "Please ask a question",
      images: [],
      context: null,
    })

    yield* needsYouWhen(f.client, (items) => items.some(Predicate.isTagged("GlobalChat")))

    const [turn] = yield* globalTurns(f.client, (turns) =>
      turns.some(({ parts }) => parts.some(isWaiting)),
    )

    const question = turn?.parts.find(isWaiting)
    assert.strictEqual(question?._tag, "Question")

    yield* f.client.AnswerGlobalRequest({
      requestId: question?.requestId ?? "",
      answer: AnswerQuestion.make({ answers: [{ chosen: [], text: "Only source files" }] }),
    })

    yield* needsYouWhen(f.client, (items) => !items.some(Predicate.isTagged("GlobalChat")))
  }),
)

const creating = (message: string) => glassCall("create_thread", forIssue(message, 1))

const issuesListed = (items: NeedsYouItems) =>
  items
    .flatMap((item) => (Predicate.isTagged(item, "Issue") ? [item] : []))
    .map(({ lead, number, title, reason }) => ({
      lead: lead.id,
      number,
      title,
      reason: Predicate.isTagged(reason, "NeedsYou")
        ? decisionSummary(reason.decision)
        : reason._tag,
    }))

const stalled = (leadId: string) => (items: NeedsYouItems) =>
  issuesListed(items).some(({ lead, reason }) => lead === leadId && reason === "Stalled")

const notStalled = (leadId: string) => Predicate.not(stalled(leadId))

const answerQuestion = (f: Fixture, threadId: string, items: NeedsYouItems) => {
  const [question] = requestsOf(items, threadId)
  assert.strictEqual(question?._tag, "Question")

  return f.client.AnswerRequest({
    threadId,
    requestId: question?.requestId ?? "",
    answer: AnswerQuestion.make({ answers: [{ chosen: [], text: "Only source files" }] }),
  })
}

describe("Leads", () => {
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
        yield* fromGreeting(sayingWhereIssueStands(1, asks("Pick a greeting")))
        yield* fromDocs(filing("Document the greeting"))
        yield* fromDocs(sayingWhereIssueStands(1, asks("Ready for review")))

        const listed = yield* needsYouWhen(
          f.client,
          (items) => issuesListed(items).filter(({ reason }) => reason !== "Stalled").length === 2,
        )

        assert.sameDeepMembers(issuesListed(listed), [
          { lead: greeting.id, number: 1, title: "Greet in French", reason: "Pick a greeting" },
          { lead: docs.id, number: 1, title: "Document the greeting", reason: "Ready for review" },
        ])

        yield* fromGreeting(sayingWhereIssueStands(1, IssueInProgress.make({})))

        const inProgress = yield* needsYouWhen(f.client, stalled(greeting.id))

        assert.sameDeepMembers(issuesListed(inProgress), [
          { lead: greeting.id, number: 1, title: "Greet in French", reason: "Stalled" },
          { lead: docs.id, number: 1, title: "Document the greeting", reason: "Ready for review" },
        ])

        yield* fromGreeting(sayingWhereIssueStands(1, IssueDone.make({})))
        yield* fromDocs(sayingWhereIssueStands(1, IssueDone.make({})))

        yield* needsYouWhen(f.client, (items) => issuesListed(items).length === 0)
      }),
  )

  it.live("drops an Issue the user answered while its Lead still works on the answer", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)
      yield* fromLead(filing("Greet in French"))

      const asking = (what: string) =>
        fromLead(sayingWhereIssueStands(1, asks(what))).pipe(
          Effect.andThen(
            needsYouWhen(f.client, (items) =>
              issuesListed(items).some(({ reason }) => reason === what),
            ),
          ),
          Effect.map((items) => items.find(Schema.is(NeedsYouIssue))),
        )

      const answering = (askedAt: DateTime.Utc, message: string) =>
        f.client.AnswerIssue({
          leadId: lead.id,
          number: 1,
          askedAt,
          messageId: crypto.randomUUID(),
          message,
        })

      const first = yield* asking("Pick a greeting")
      assert.isDefined(first)
      yield* answering(first.since, "hold:lead")

      yield* needsYouWhen(f.client, (items) => issuesListed(items).length === 0)
      assert.isTrue(holding((yield* f.transcript(lead.id, holding)).slice(-1)))
      yield* f.release("lead")
      yield* needsYouWhen(f.client, stalled(lead.id))

      yield* asking("Pick another greeting")

      const stale = yield* answering(first.since, "An answer to the first question").pipe(
        Effect.flip,
      )

      assert.include(stale.message, "The questions changed")

      assert.deepStrictEqual(
        issuesListed(yield* current(f.client)).map(({ reason }) => reason),
        ["Pick another greeting"],
      )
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

      const waiting = yield* needsYouWhen(
        f.client,
        (items) => requestsOf(items, asking.id).length > 0,
      )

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

      const waiting = yield* needsYouWhen(
        f.client,
        (items) => requestsOf(items, lead.id).length > 0,
      )

      yield* answerQuestion(f, lead.id, waiting)
      yield* f.transcript(lead.id, settled(1))
      const finished = yield* current(f.client)
      assert.isUndefined(threadItem(finished, lead.id))

      yield* f.send(lead.id, "fail:The model is gone")

      yield* needsYouWhen(f.client, listsUnfinished(lead.id))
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
        yield* needsYouWhen(f.client, notStalled(lead.id))

        const seen = yield* Ref.make<ReadonlyArray<NeedsYouItems>>([])
        const watching = yield* Deferred.make<void>()

        yield* f.client.WatchNeedsYou().pipe(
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
        yield* needsYouWhen(f.client, notStalled(lead.id))

        assert.isFalse((yield* Ref.get(seen)).some(stalled(lead.id)))

        yield* f.release("update")
        yield* needsYouWhen(f.client, stalled(lead.id))
      }),
  )
})
