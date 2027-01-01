import { assert, describe, it } from "@effect/vitest"
import { DecisionAnswered, NeedsYouLeadQuestion, VisualizationShown } from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import { asks } from "../../test/asks"
import { settledWhen } from "../../test/standings"
import { until } from "../../test/until"
import {
  askingUserAbout,
  callsFrom,
  decodeCall,
  glassCall,
  lastSettled,
  lastText,
  leadWithAThread,
  presentingPlan,
  questionWhen,
} from "../../test/threadsFixture"

const decodeShown = decodeCall(VisualizationShown)

const decodeListed = decodeCall(
  Schema.Struct({
    threads: Schema.Array(
      Schema.Struct({
        thread: Schema.Struct({ id: Schema.String }),
        asksUser: Schema.optionalKey(
          Schema.Struct({
            what: Schema.String,
            questions: Schema.Array(
              Schema.Struct({ ask: Schema.String, options: Schema.Array(Schema.String) }),
            ),
          }),
        ),
      }),
    ),
  }),
)

describe("A Lead's question", () => {
  it.live("is asked by its own Lead alone", () =>
    Effect.gen(function* () {
      const { f, thread } = yield* leadWithAThread()
      const other = callsFrom(f, (yield* f.startLead("The docs.")).id)
      const ordinary = yield* f.start()

      const refused = [
        yield* other(askingUserAbout(thread.id, asks("Pick a greeting"))),
        yield* f.pastTheHost(ordinary.id, "ask_user", {
          threadId: thread.id,
          decision: null,
        }),
      ]

      assert.deepStrictEqual(
        refused.map(({ text }) => text),
        [
          "You didn't start that Thread, so you can't ask the user about it. Leave threadId out to ask about no Thread.",
          "Only a Lead does this, and you aren't one. A Lead is a Thread the user starts as one from Threads.",
        ],
      )
    }),
  )

  it.live("is withdrawn when the user settles the Thread, and more work leaves none behind", () =>
    Effect.gen(function* () {
      const { f, fromLead, thread } = yield* leadWithAThread()
      yield* fromLead(askingUserAbout(thread.id, asks("Pick a greeting")))
      yield* questionWhen(f, thread.id)

      yield* f.client.SettleThread({ threadId: thread.id })
      yield* questionWhen(f, thread.id, Predicate.isNull)
      yield* settledWhen(f.client, (ids) => ids.includes(thread.id))

      yield* fromLead(glassCall("send_thread_message", { threadId: thread.id, message: "Go on" }))
      yield* settledWhen(f.client, (ids) => !ids.includes(thread.id))
      assert.isNull(yield* questionWhen(f, thread.id, () => true))
    }),
  )

  it.live(
    "about no Thread waits on the Lead itself, outlives settling it, and is answered there",
    () =>
      Effect.gen(function* () {
        const { f, lead, fromLead, thread } = yield* leadWithAThread()
        yield* fromLead(askingUserAbout(undefined, asks("Which license?", ["MIT", "Apache 2.0"])))

        const asked = (yield* until(f.client.WatchNeedsYou(), (items) => items.length > 0)).find(
          Schema.is(NeedsYouLeadQuestion),
        )

        assert(asked !== undefined)
        assert.deepStrictEqual([asked.id, asked.leadId], [lead.id, lead.id])
        assert.isNull(yield* questionWhen(f, thread.id, () => true))

        yield* f.client.SettleThread({ threadId: lead.id })
        yield* f.client.BringBackThread({ threadId: lead.id })
        assert.isNotNull(yield* questionWhen(f, lead.id, () => true))

        yield* f.client.AnswerLeadQuestion({
          threadId: lead.id,
          askedAt: asked.question.askedAt,
          messageId: crypto.randomUUID(),
          message: "- Which license? MIT",
          answer: "MIT",
        })

        const turns = yield* f.transcript(lead.id, lastSettled("- Which license? MIT"))
        assert.deepStrictEqual(
          turns.at(-1)?.context,
          DecisionAnswered.make({ asked: "Which license?", isPlan: false, answer: "MIT" }),
        )
        assert.isNull(yield* questionWhen(f, lead.id, () => true))
      }),
  )

  it.live(
    "with several questions records what it asked, and the Lead gets the user's answers",
    () =>
      Effect.gen(function* () {
        const { f, lead, fromLead, thread } = yield* leadWithAThread()

        const layout = {
          ask: "How should it lay out the days?",
          options: [{ label: "List", recommended: true as const }, { label: "Columns" }],
        }

        const unit = {
          ask: "Which unit?",
          options: [{ label: "Celsius", recommended: true as const }, { label: "Fahrenheit" }],
          skippable: true as const,
        }

        yield* fromLead(
          askingUserAbout(thread.id, {
            answer: "Show the days as a list.",
            questions: [layout, unit],
          }),
        )
        const asked = yield* questionWhen(f, thread.id)
        assert(asked !== null)

        const message = `- ${layout.ask} Columns\n- ${unit.ask} Celsius (the default)`
        yield* f.client.AnswerLeadQuestion({
          threadId: thread.id,
          askedAt: asked.askedAt,
          messageId: crypto.randomUUID(),
          message,
        })

        const turn = (yield* f.transcript(lead.id, lastSettled(message))).at(-1)
        assert.deepStrictEqual(
          turn?.context,
          DecisionAnswered.make({ asked: layout.ask, isPlan: false }),
        )
        assert.include(lastText(turn)?.text, message)
        assert.notInclude(lastText(turn)?.text, "Show the days as a list.")
      }),
  )

  it.live("is listed with its Thread in list_threads", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, thread } = yield* leadWithAThread()
      yield* fromLead(askingUserAbout(thread.id, asks("Pick a greeting", ["Hallo", "Guten Tag"])))
      const ordinary = yield* f.start()

      const { threads } = decodeListed(yield* fromLead(glassCall("list_threads", {})))
      const asksOf = (id: string) => threads.find((one) => one.thread.id === id)?.asksUser

      assert.isUndefined(asksOf(ordinary.id))
      assert.isUndefined(asksOf(lead.id))
      assert.deepStrictEqual(asksOf(thread.id), {
        what: "Pick a greeting",
        questions: [{ ask: "Pick a greeting", options: ["Hallo", "Guten Tag"] }],
      })
    }),
  )

  it.live("that is a plan settles its Thread once the user approves it", () =>
    Effect.gen(function* () {
      const { f, lead, thread } = yield* leadWithAThread()
      const fromThread = callsFrom(f, thread.id)
      yield* fromThread(glassCall("save_glass_doc", { name: "french-plan", text: "The plan." }))
      yield* fromThread(presentingPlan("french-plan"))
      const asked = yield* questionWhen(f, thread.id)
      assert(asked !== null)

      yield* f.client.AnswerLeadQuestion({
        threadId: thread.id,
        askedAt: asked.askedAt,
        messageId: crypto.randomUUID(),
        message: "I approve the plan:\n- Which greeting? Salut",
      })

      const turn = (yield* f.transcript(
        lead.id,
        lastSettled("I approve the plan:\n- Which greeting? Salut"),
      )).at(-1)

      assert.deepStrictEqual(
        turn?.context,
        DecisionAnswered.make({ asked: "Which greeting?", isPlan: true }),
      )

      assert.deepStrictEqual(yield* settledWhen(f.client, (ids) => ids.length > 0), [thread.id])
      assert.isNull(yield* questionWhen(f, thread.id, () => true))
    }),
  )

  it.live("shows a Visualization only once it was shown", () =>
    Effect.gen(function* () {
      const { fromLead, thread } = yield* leadWithAThread()

      const askingAbout = (visualization: string) =>
        askingUserAbout(thread.id, {
          ...asks("Pick a greeting"),
          figures: [{ visualization, caption: "Both greetings" }],
        })

      const unknown = yield* fromLead(askingAbout("nowhere"))
      assert.equal(unknown.status, "failed")
      assert.include(unknown.text, 'no Visualization "nowhere"')

      const { visualization } = decodeShown(
        yield* fromLead(
          glassCall("show_visualization", { title: "Greetings", html: "<!doctype html><p>Hi</p>" }),
        ),
      )

      const asked = yield* fromLead(askingAbout(visualization.id))
      assert.equal(asked.status, "done", asked.text)
    }),
  )

  it.live("is a plan only under a Lead, and never over the Lead's own question", () =>
    Effect.gen(function* () {
      const { f, fromLead, thread } = yield* leadWithAThread()
      const fromThread = callsFrom(f, thread.id)

      const missing = yield* fromThread(presentingPlan("french-plan"))
      assert.include(missing.text, 'There\'s no Doc named "french-plan"')

      yield* fromThread(glassCall("save_glass_doc", { name: "french-plan", text: "The plan." }))
      yield* fromThread(presentingPlan("french-plan"))

      const asked = yield* questionWhen(f, thread.id)
      assert(asked !== null)
      assert.equal(asked.planDoc, "french-plan")

      const again = yield* fromThread(presentingPlan("french-plan", "Say salut."))
      assert.equal(again.status, "done", again.text)
      assert.include(again.text, '"changed":[]')

      const asksMore = yield* fromThread(presentingPlan("french-plan", "Say salut.", "Hello?"))
      assert.include(asksMore.text, '"changed":["Hello?"]')

      yield* fromLead(askingUserAbout(thread.id, asks("Pick a greeting")))
      const overLead = yield* fromThread(presentingPlan("french-plan"))
      assert.include(overLead.text, "already asks the user something else")

      const fromTheLead = yield* fromLead(presentingPlan("french-plan"))
      assert.include(fromTheLead.text, "Only a Thread that a Lead started")
    }),
  )
})
