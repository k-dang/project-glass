import { randomUUID } from "node:crypto"
import { assert, describe, it } from "@effect/vitest"
import {
  decisionSummary,
  AllowRequest,
  AnswerQuestion,
  isWaiting,
  NeedsYouLeadQuestion,
  NeedsYouReport,
  type NeedsYouItems,
} from "@glass/contracts"
import { DateTime, Effect, Predicate, Schema } from "effect"
import {
  callsFrom,
  callsIn,
  createdBy,
  createdIn,
  type Fixture,
  glassCall,
  globalTurns,
  holding,
  askingUserAbout,
  settled,
  settling,
  thisDevice,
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

const reportsListed = (items: NeedsYouItems) => items.filter(Schema.is(NeedsYouReport))

const creating = (message: string, name?: string) =>
  glassCall("create_thread", { ...thisDevice(message), ...(name !== undefined && { name }) })

const leadQuestionsListed = (items: NeedsYouItems) =>
  items
    .flatMap((item) => (Predicate.isTagged(item, "LeadQuestion") ? [item] : []))
    .map(({ leadId, id, name, question }) => ({
      lead: leadId,
      id,
      name,
      asks: decisionSummary(question.decision),
    }))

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
    "lists what each Lead asks about its Threads, until the Lead withdraws it or settles the Thread",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const greeting = yield* f.startLead("The greeting.")
        const docs = yield* f.startLead("The docs.")
        const fromGreeting = callsFrom(f, greeting.id)
        const fromDocs = callsFrom(f, docs.id)
        const thread = createdBy(yield* fromGreeting(creating("Say hi", "Greet in French")))
        yield* f.transcript(greeting.id, settled(2))
        const page = createdBy(yield* fromDocs(creating("Say hi", "Document the greeting")))
        yield* fromGreeting(askingUserAbout(thread.id, asks("Pick a greeting")))
        yield* fromDocs(askingUserAbout(page.id, asks("Which page?")))

        const asked = {
          lead: docs.id,
          id: page.id,
          name: "Document the greeting",
          asks: "Which page?",
        }

        const started = {
          lead: greeting.id,
          id: thread.id,
          name: "Greet in French",
          asks: "Pick a greeting",
        }

        const listed = yield* needsYouWhen(
          f.client,
          (items) => leadQuestionsListed(items).length === 2,
        )

        assert.sameDeepMembers(leadQuestionsListed(listed), [started, asked])

        yield* fromGreeting(askingUserAbout(thread.id, null))

        const left = yield* needsYouWhen(
          f.client,
          (items) => leadQuestionsListed(items).length === 1,
        )

        assert.deepStrictEqual(leadQuestionsListed(left), [asked])

        yield* fromDocs(settling(page.id))
        yield* needsYouWhen(f.client, (items) => leadQuestionsListed(items).length === 0)
      }),
  )

  it.live(
    "drops a Thread's question the user answered while its Lead still works on the answer",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const lead = yield* f.startLead("The greeting.")
        const fromLead = callsFrom(f, lead.id)
        const thread = createdBy(yield* fromLead(creating("Say hi")))
        yield* f.transcript(lead.id, settled(2))

        const asking = (what: string) =>
          fromLead(askingUserAbout(thread.id, asks(what))).pipe(
            Effect.andThen(
              needsYouWhen(f.client, (items) =>
                leadQuestionsListed(items).some((item) => item.asks === what),
              ),
            ),
            Effect.map((items) => items.find(Schema.is(NeedsYouLeadQuestion))),
          )

        const answering = (askedAt: DateTime.Utc, message: string) =>
          f.client.AnswerLeadQuestion({
            threadId: thread.id,
            askedAt,
            messageId: crypto.randomUUID(),
            message,
          })

        const first = yield* asking("Pick a greeting")
        assert.isDefined(first)
        yield* answering(first.question.askedAt, "hold:lead")

        yield* needsYouWhen(f.client, (items) => leadQuestionsListed(items).length === 0)
        assert.isTrue(holding((yield* f.transcript(lead.id, holding)).slice(-1)))
        yield* f.release("lead")

        yield* asking("Pick another greeting")

        const stale = yield* answering(
          first.question.askedAt,
          "An answer to the first question",
        ).pipe(Effect.flip)

        assert.include(stale.message, "The questions changed")

        assert.deepStrictEqual(
          leadQuestionsListed(yield* current(f.client)).map((item) => item.asks),
          ["Pick another greeting"],
        )
      }),
  )

  it.live("lists what a Lead wrote in an Update until it is read, past a look and a relaunch", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const thread = createdBy(yield* callsFrom(f, lead.id)(creating("Say hi")))
      const turns = yield* f.transcript(lead.id, settled(2))
      const told = turns.at(-1)
      assert(told?.ended)

      const [report] = reportsListed(
        yield* needsYouWhen(f.client, (items) => reportsListed(items).length > 0),
      )

      assert(report !== undefined)
      assert.deepStrictEqual([report.leadId, report.turnId], [lead.id, told.id])
      assert.deepStrictEqual(report.update, told.context)
      assert.deepStrictEqual(report.reply, told.parts.filter(Predicate.isTagged("Text")))
      assert.include(JSON.stringify(report.update), thread.id)

      yield* f.client.MarkTurnSeen({ threadId: lead.id, endedAt: told.ended.at })
      yield* f.quit
      const relaunched = yield* f.restart
      assert.deepStrictEqual(reportsListed(yield* current(relaunched)), [report])

      yield* relaunched.MarkReportRead(report)
      yield* needsYouWhen(relaunched, (items) => reportsListed(items).length === 0)

      yield* f.quit
      assert.deepStrictEqual(reportsListed(yield* current(yield* f.restart)), [])
    }),
  )

  it.live("leaves out what a Lead's Threads finish or fail, but lists their Questions", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const lead = yield* f.startLead("The greeting.")
      const fromLead = callsFrom(f, lead.id)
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
})
