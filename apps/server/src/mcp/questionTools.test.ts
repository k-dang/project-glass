import { assert, describe, it } from "@effect/vitest"
import {
  AllowRequest,
  AnswerQuestion,
  type InboxItems,
  isWaiting,
  type QuestionReply,
  type Turn,
} from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { eventually } from "../../test/eventually"
import { inboxWhen } from "../../test/inboxWhen"
import { eventsTool } from "../../test/pullRequestUpdates"
import {
  calledBy,
  callsFrom,
  callsIn,
  callsSettled,
  createdBy,
  filing,
  type Fixture,
  forIssue,
  glassCall,
  settled,
  threadEventsTold,
  threadsFixture,
} from "../../test/threadsFixture"

const leadWithAThread = Effect.gen(function* () {
  const f = yield* threadsFixture
  const lead = yield* f.startLead("The greeting.")
  const fromLead = callsFrom(f, lead.id)
  yield* fromLead(filing("Greet in French"))

  const asking = createdBy(
    (yield* fromLead(glassCall("create_thread", forIssue("Say hi", 1)))).text,
  )

  yield* f.transcript(lead.id, settled(3))

  return { f, lead, fromLead, asking }
})

const waitingIn = (f: Fixture, threadId: string) =>
  f
    .transcript(threadId, (turns) => turns.some(({ parts }) => parts.some(isWaiting)))
    .pipe(Effect.map((turns) => turns.flatMap(({ parts }) => parts.filter(isWaiting))[0]!))

const questionIn = (turns: ReadonlyArray<Turn>) =>
  turns
    .flatMap(({ parts }) => parts)
    .find((part) => Predicate.isTagged(part, "Question") && part.status !== "waiting")

const promptOf = (turn: Turn | undefined) =>
  turn?.parts.flatMap((part) => (Predicate.isTagged(part, "Text") ? [part.text] : [])).join("\n") ??
  ""

const requestsIn = (items: InboxItems, threadId: string) =>
  items.flatMap((item) =>
    Predicate.isTagged(item, "Thread") && item.thread.id === threadId
      ? item.reasons.flatMap((reason) =>
          Predicate.isTagged(reason, "WaitingRequests") ? reason.requests : [],
        )
      : [],
  )

const answering = (threadId: string, requestId: string, answers: ReadonlyArray<QuestionReply>) =>
  glassCall("answer_thread_question", { threadId, requestId, answers: [...answers] })

const onlySourceFiles = [{ chosen: ["Only source files"], text: null }]

describe("A Lead answering its Threads' Questions", () => {
  it.live(
    "is woken with the Question a Thread it started asks, and its answer carries the Thread on as the Lead's",
    () =>
      Effect.gen(function* () {
        const { f, lead, fromLead, asking } = yield* leadWithAThread
        yield* f.send(asking.id, "Please ask a question")
        const question = yield* waitingIn(f, asking.id)

        const listed = yield* inboxWhen(
          f.client,
          (items) => requestsIn(items, asking.id).length > 0,
        )

        const [, , , update] = yield* f.transcript(lead.id, settled(4))

        const answered = yield* fromLead(answering(asking.id, question.requestId, onlySourceFiles))
        const carriedOn = yield* f.transcript(asking.id, settled(2))
        yield* inboxWhen(f.client, (items) => requestsIn(items, asking.id).length === 0)

        assert.deepStrictEqual(
          requestsIn(listed, asking.id).map(({ _tag }) => _tag),
          ["Question"],
        )
        assert.deepStrictEqual(threadEventsTold(update === undefined ? [] : [update]), [
          [asking.id, "ThreadAsked"],
        ])
        assert.include(promptOf(update), `request id ${question.requestId}`)
        assert.include(promptOf(update), "Question: Which files should change?")
        assert.include(promptOf(update), "- Only source files")
        assert.equal(answered.status, "done")
        assert.deepInclude(questionIn(carriedOn), {
          status: "answered",
          answers: onlySourceFiles,
          answeredBy: "Greeter",
        })
      }),
  )

  it.live("is not told of a Permission request, and can't allow one", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, asking } = yield* leadWithAThread
      yield* f.send(asking.id, "Please ask permission")
      const request = yield* waitingIn(f, asking.id)
      const { events } = yield* eventsTool(f)

      yield* eventually(
        events().pipe(
          Effect.filterOrFail(
            (found) =>
              found.some(
                (event) =>
                  Predicate.isTagged(event, "ThreadWaiting") &&
                  event.requestId === request.requestId,
              ),
            () => "Glass hasn't logged that the Thread waits yet",
          ),
        ),
      )

      const refused = yield* fromLead(
        answering(asking.id, request.requestId, [{ chosen: [], text: "Allow" }]),
      )

      const stillWaiting = yield* waitingIn(f, asking.id)

      yield* f.client.AnswerRequest({
        threadId: asking.id,
        requestId: request.requestId,
        answer: AllowRequest.make({}),
      })
      yield* f.transcript(asking.id, settled(2))

      const turns = yield* f.transcript(
        lead.id,
        (all) => threadEventsTold(all).length === 2 && all.every(({ ended }) => ended !== null),
      )

      assert.deepStrictEqual(refused, {
        status: "failed",
        text: "That's a Permission request, and only the user allows or denies those, in the Inbox or the Thread. Leave it to them.",
      })
      assert.equal(stillWaiting.requestId, request.requestId)
      assert.deepStrictEqual(threadEventsTold(turns), [
        [asking.id, "ThreadFinished"],
        [asking.id, "ThreadFinished"],
      ])
    }),
  )

  it.live(
    "is refused an answer that doesn't fit, one the user gave first, and anyone else's Thread",
    () =>
      Effect.gen(function* () {
        const { f, lead, fromLead, asking } = yield* leadWithAThread
        yield* f.send(asking.id, "Please ask a question")
        const question = yield* waitingIn(f, asking.id)
        yield* f.transcript(lead.id, settled(4))

        const misfit = yield* fromLead(
          answering(asking.id, question.requestId, [{ chosen: ["Every file"], text: null }]),
        )

        yield* f.client.AnswerRequest({
          threadId: asking.id,
          requestId: question.requestId,
          answer: AnswerQuestion.make({ answers: onlySourceFiles }),
        })
        const answeredFirst = yield* f.transcript(asking.id, settled(2))

        const late = yield* fromLead(answering(asking.id, question.requestId, onlySourceFiles))

        const ordinary = yield* f.start(answering(asking.id, question.requestId, onlySourceFiles))
        const [fromOrdinary] = callsIn(yield* f.transcript(ordinary.id, callsSettled(1)))
        const notStarted = yield* fromLead(answering(ordinary.id, "any", onlySourceFiles))

        assert.deepStrictEqual(
          [misfit, late, calledBy(fromOrdinary), notStarted],
          [
            {
              status: "failed",
              text: "That answer doesn't fit the Question. Give one reply per question, in order, each either the labels you chose from its options (one, unless it allows several) or your own words where it allows them, not both.",
            },
            {
              status: "failed",
              text: "That Question is no longer waiting: the user may have answered it first, or its Turn ended. Read the Thread's transcript to see what happened.",
            },
            {
              status: "failed",
              text: "Only a Lead answers the Questions of the Threads it started, and you aren't one.",
            },
            {
              status: "failed",
              text: "You didn't start that Thread, so you can't answer its Question. Only the user, or the Lead that started it, can.",
            },
          ],
        )
        assert.notProperty(questionIn(answeredFirst), "answeredBy")
      }),
  )
})
