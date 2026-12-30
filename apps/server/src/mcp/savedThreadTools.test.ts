import { assert, describe, it } from "@effect/vitest"
import {
  LeadThread,
  LeadThreadClosed,
  LeadThreadOpen,
  PullRequestRef,
  VisualizationShown,
  listValues,
} from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import { asks } from "../../test/asks"
import { settledWhen } from "../../test/standings"
import { leadPullRequestFor } from "../../test/threadWithPullRequest"
import {
  callsFrom,
  createdBy,
  decodeCall,
  glassCall,
  leadThreadsWhere,
  leadWithAThread,
  presentingPlan,
  savedBy,
  savingThread,
  sayingWhereThreadStands,
  settled,
  standingWhere,
  thisDevice,
  threadsFixture,
} from "../../test/threadsFixture"
import { until } from "../../test/until"

const decodeShown = decodeCall(VisualizationShown)

const decodeStood = decodeCall(
  Schema.Struct({ thread: LeadThread, note: Schema.optionalKey(Schema.String) }),
)

const decodeListed = decodeCall(
  Schema.Struct({
    threads: Schema.Array(
      Schema.Struct({
        thread: Schema.Struct({ id: Schema.String }),
        leadThreads: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              id: Schema.String,
              name: Schema.String,
              standing: Schema.String,
              notStarted: Schema.optionalKey(
                Schema.Struct({ waitsFor: Schema.optionalKey(Schema.String) }),
              ),
              needsYou: Schema.optionalKey(Schema.String),
              questions: Schema.optionalKey(
                Schema.Array(
                  Schema.Struct({ ask: Schema.String, options: Schema.Array(Schema.String) }),
                ),
              ),
              readyPullRequest: Schema.optionalKey(PullRequestRef),
              stalled: Schema.Boolean,
            }),
          ),
        ),
      }),
    ),
  }),
)

const aLead = Effect.gen(function* () {
  const f = yield* threadsFixture
  const lead = yield* f.startLead("The greeting.")

  return { f, lead, fromLead: callsFrom(f, lead.id) }
})

const listedOf = (fromLead: ReturnType<typeof callsFrom>) =>
  fromLead(glassCall("list_threads", {})).pipe(
    Effect.map((listed) =>
      decodeListed(listed).threads.flatMap(({ leadThreads = [] }) => leadThreads),
    ),
  )

describe("A Lead's Threads", () => {
  it.live("saved for later start under the same id, and can be replaced or dropped before", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead } = yield* aLead
      const first = savedBy(yield* fromLead(savingThread("Greet in French")))
      const dropped = savedBy(yield* fromLead(savingThread("Greet in Dutch")))
      const replaced = savedBy(yield* fromLead(savingThread("Greet in German", { id: first.id })))
      yield* fromLead(sayingWhereThreadStands(dropped.id, LeadThreadClosed.make({})))

      const listing = yield* fromLead(glassCall("list_started_work", {}))
      assert.include(listing.text, "Greet in German, as the user asked.")
      assert.notInclude(listing.text, "Greet in Dutch")

      const starting = glassCall("create_thread", { ...thisDevice("Say hallo"), saved: first.id })
      const thread = createdBy(yield* fromLead(starting))
      yield* f.transcript(lead.id, settled(7))
      const again = yield* fromLead(starting)

      assert.deepStrictEqual([replaced.id, thread.id], [first.id, first.id])
      assert.equal(thread.name, "Greet in German")
      assert.include(again.text, "has already started")
      assert.deepStrictEqual(
        (yield* leadThreadsWhere(f, () => true)).map(({ id, unstarted }) => [id, unstarted]),
        [[first.id, null]],
      )
    }),
  )

  it.live("are saved, started and said to stand by their own Lead alone", () =>
    Effect.gen(function* () {
      const { f, fromLead } = yield* aLead
      const saved = savedBy(yield* fromLead(savingThread("Greet in French")))
      const other = callsFrom(f, (yield* f.startLead("The docs.")).id)
      const ordinary = yield* f.start()

      const starting = { ...thisDevice("Say bonjour"), saved: saved.id }
      const closing = yield* other(sayingWhereThreadStands(saved.id, LeadThreadClosed.make({})))
      const starts = yield* other(glassCall("create_thread", starting))

      const fromOrdinary = yield* f.pastTheHost(ordinary.id, "save_thread", {
        name: "Greet in German",
        task: "Say hallo, not hello.",
      })

      assert.deepStrictEqual(
        [closing, starts, fromOrdinary].map(({ text }) => text),
        [
          `You have no Thread "${saved.id}". A Lead reaches only the Threads it saved or started itself.`,
          `You have no Thread "${saved.id}". A Lead reaches only the Threads it saved or started itself.`,
          "Only a Lead does this, and you aren't one. A Lead is a Thread the user starts as one from Threads.",
        ],
      )
    }),
  )

  it.live("settle without a PR once Closed, until more work or the user brings them back", () =>
    Effect.gen(function* () {
      const { f, fromLead, thread } = yield* leadWithAThread()

      assert.notInclude(yield* settledWhen(f.client, () => true), thread.id)

      yield* fromLead(sayingWhereThreadStands(thread.id, LeadThreadClosed.make({})))
      yield* settledWhen(f.client, (ids) => ids.includes(thread.id))

      yield* fromLead(glassCall("send_thread_message", { threadId: thread.id, message: "Go on" }))
      yield* settledWhen(f.client, (ids) => !ids.includes(thread.id))
      assert.deepStrictEqual(yield* standingWhere(f, thread.id), LeadThreadOpen.make({}))
    }),
  )

  it.live("name a PR as ready only at a head commit Glass can match, until sent more work", () =>
    Effect.gen(function* () {
      const { f, fromLead } = yield* aLead
      yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
      const head = "7".repeat(40)
      const newer = "8".repeat(40)

      const { thread, pullRequest } = yield* leadPullRequestFor(f, fromLead, 7, {
        head: { sha: head, files: {} },
      })

      const other = createdBy(yield* fromLead(glassCall("create_thread", thisDevice("Say hi"))))
      const ref = new PullRequestRef(pullRequest)

      const naming = (threadId: string, commit: string) =>
        fromLead(
          sayingWhereThreadStands(
            threadId,
            LeadThreadOpen.make({ ready: { pullRequest: ref, head: commit } }),
          ),
        )

      const readyInList = listedOf(fromLead).pipe(
        Effect.map((listed) => listed.find(({ id }) => id === thread.id)?.readyPullRequest),
      )

      assert.isUndefined(decodeStood(yield* naming(thread.id, head)).note)
      assert.deepStrictEqual(yield* readyInList, ref)

      assert.include((yield* naming(thread.id, newer.slice(0, 7))).text, "isn't a full commit")
      assert.include((yield* naming(other.id, head)).text, "isn't a PR of that Thread")

      const unmatched = decodeStood(yield* naming(thread.id, newer))
      assert.include(
        unmatched.note,
        `the head commit Glass last read is ${head}, and you named ${newer}`,
      )
      assert.isUndefined(yield* readyInList)

      yield* naming(thread.id, head)
      yield* fromLead(glassCall("send_thread_message", { threadId: thread.id, message: "Go on" }))
      assert.deepStrictEqual(yield* standingWhere(f, thread.id), LeadThreadOpen.make({}))

      pullRequest.edit({ state: "MERGED" })
      yield* f.client.ListPullRequests()
      yield* until(f.client.WatchThreadPullRequests().pipe(listValues), (listed) =>
        listed.every(({ state }) => Predicate.isTagged(state, "Merged")),
      )

      assert.include((yield* naming(thread.id, head)).text, "has already merged")
    }),
  )

  it.live("can wait for another until it is Closed, but never for themselves", () =>
    Effect.gen(function* () {
      const { fromLead, thread: first } = yield* leadWithAThread()

      const waiting = (name: string, waitsFor: string, id?: string) =>
        fromLead(savingThread(name, { waitsFor, ...(id !== undefined && { id }) }))

      const second = savedBy(yield* waiting("Greet in German", first.id))
      const third = savedBy(yield* waiting("Greet in Dutch", second.id))

      const awaitedOf = listedOf(fromLead).pipe(
        Effect.map(
          (listed) => new Map(listed.map(({ id, notStarted }) => [id, notStarted?.waitsFor])),
        ),
      )

      assert.equal((yield* awaitedOf).get(second.id), first.id)
      assert.include((yield* waiting("Loop", second.id, second.id)).text, "wait for itself")
      assert.include((yield* waiting("Loop", third.id, second.id)).text, "wait for itself")
      assert.include((yield* waiting("Lost", "nowhere")).text, 'You have no Thread "nowhere"')

      const asking = savedBy(yield* waiting("Greet in Danish", first.id))
      yield* fromLead(sayingWhereThreadStands(asking.id, asks("Formal or casual?")))

      const closed = yield* fromLead(sayingWhereThreadStands(first.id, LeadThreadClosed.make({})))

      assert.equal(
        decodeStood(closed).note,
        `Waited for this one, so start now: "Greet in German" (${second.id}).`,
      )
      assert.isUndefined((yield* awaitedOf).get(second.id))
      assert.include((yield* waiting("Late", first.id)).text, "already finished")
    }),
  )

  it.live("are listed with their Lead in list_threads, with what each needs", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, thread } = yield* leadWithAThread()
      const saved = savedBy(yield* fromLead(savingThread("Greet in German")))
      yield* fromLead(
        sayingWhereThreadStands(saved.id, asks("Pick a greeting", ["Hallo", "Guten Tag"])),
      )
      const ordinary = yield* f.start()

      const { threads } = decodeListed(yield* fromLead(glassCall("list_threads", {})))
      const listed = threads.find((one) => one.thread.id === lead.id)?.leadThreads

      assert.isUndefined(threads.find((one) => one.thread.id === ordinary.id)?.leadThreads)
      assert.deepInclude(
        listed?.find(({ id }) => id === thread.id),
        { standing: "Open", stalled: false },
      )
      assert.deepInclude(
        listed?.find(({ id }) => id === saved.id),
        {
          name: "Greet in German",
          standing: "NeedsYou",
          notStarted: {},
          needsYou: "Pick a greeting",
          questions: [{ ask: "Pick a greeting", options: ["Hallo", "Guten Tag"] }],
        },
      )
    }),
  )

  it.live("that wrote a plan are Closed and Settled once the user approves it", () =>
    Effect.gen(function* () {
      const { f, thread } = yield* leadWithAThread()
      const fromThread = callsFrom(f, thread.id)
      yield* fromThread(glassCall("save_glass_doc", { name: "french-plan", text: "The plan." }))
      yield* fromThread(presentingPlan("french-plan"))
      const asked = yield* standingWhere(f, thread.id, Predicate.isTagged("NeedsYou"))
      assert(Predicate.isTagged(asked, "NeedsYou"))

      yield* f.client.AnswerLeadThread({
        threadId: thread.id,
        askedAt: asked.askedAt,
        messageId: crypto.randomUUID(),
        message: "I approve the plan.",
      })

      assert.deepStrictEqual(yield* settledWhen(f.client, (ids) => ids.length > 0), [thread.id])
      assert.deepStrictEqual(yield* standingWhere(f, thread.id), LeadThreadClosed.make({}))
    }),
  )

  it.live("ask about a Visualization only once it was shown", () =>
    Effect.gen(function* () {
      const { fromLead } = yield* aLead
      const saved = savedBy(yield* fromLead(savingThread("Greet in French")))

      const askingAbout = (visualization: string) => {
        const { decision } = asks("Pick a greeting")

        return sayingWhereThreadStands(saved.id, {
          ...asks("Pick a greeting"),
          decision: { ...decision, figures: [{ visualization, caption: "Both greetings" }] },
        })
      }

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

  it.live("present a plan only under a Lead, and never over another question", () =>
    Effect.gen(function* () {
      const { f, fromLead, thread } = yield* leadWithAThread()
      const fromThread = callsFrom(f, thread.id)

      const missing = yield* fromThread(presentingPlan("french-plan"))
      assert.include(missing.text, 'There\'s no Doc named "french-plan"')

      yield* fromThread(glassCall("save_glass_doc", { name: "french-plan", text: "The plan." }))
      yield* fromThread(presentingPlan("french-plan"))

      const asked = yield* standingWhere(f, thread.id, Predicate.isTagged("NeedsYou"))
      assert(Predicate.isTagged(asked, "NeedsYou"))
      assert.equal(asked.planDoc, "french-plan")

      const again = yield* fromThread(presentingPlan("french-plan", "Say salut."))
      assert.equal(again.status, "done", again.text)
      assert.include(again.text, '"changed":[]')

      const asksMore = yield* fromThread(presentingPlan("french-plan", "Say salut.", "Hello?"))
      assert.include(asksMore.text, '"changed":["Hello?"]')

      const stale = yield* f.client
        .AnswerLeadThread({
          threadId: thread.id,
          askedAt: asked.askedAt,
          messageId: crypto.randomUUID(),
          message: "I approve the plan.",
        })
        .pipe(Effect.flip)

      assert.include(stale.message, "The questions changed")

      yield* fromLead(sayingWhereThreadStands(thread.id, asks("Pick a greeting")))
      const overLead = yield* fromThread(presentingPlan("french-plan"))
      assert.include(overLead.text, "already asks the user something else")

      yield* fromLead(sayingWhereThreadStands(thread.id, LeadThreadClosed.make({})))
      const overClosed = yield* fromThread(presentingPlan("french-plan"))
      assert.include(overClosed.text, "already closed this Thread")

      const fromTheLead = yield* fromLead(presentingPlan("french-plan"))
      assert.include(fromTheLead.text, "Only a Thread that a Lead started")
    }),
  )
})
