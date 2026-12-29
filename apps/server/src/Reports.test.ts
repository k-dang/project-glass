import { assert, describe, it } from "@effect/vitest"
import { picturesOf, type ReportInput, type Thread, type Turn } from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  calledBy,
  callsFrom,
  callsIn,
  callsSettled,
  createdBy,
  type Fixture,
  filing,
  forIssue,
  glassCall,
  holding,
  reportWhen,
  settled,
  startedWorkTold,
  threadsFixture,
  writingReport,
} from "../test/threadsFixture"
import { commitIn } from "../test/syntheticCheckout"
import { until } from "../test/until"

const greeted: ReportInput = {
  changed: "The greeting now names the user.",
  checked: [{ claim: "The greeting names the user.", how: "Ran the greeter with a name." }],
  unchecked: [{ claim: "Names with accents.", why: "No test data has one." }],
}

const replied = (message: string) => JSON.stringify({ message })

const finishTurn = Effect.fnUntraced(function* (f: Fixture, thread: Thread, turns: number) {
  yield* f.send(thread.id, "Say hello")
  yield* f.transcript(thread.id, settled(turns))
})

const finishedTold = (turns: ReadonlyArray<Turn>) =>
  startedWorkTold(turns).flatMap(({ event }) =>
    Predicate.isTagged(event, "ThreadFinished") ? [event] : [],
  )

const lastTold = (turns: ReadonlyArray<Turn>, thread: Thread) =>
  finishedTold(turns).findLast(({ threadId }) => threadId === thread.id)

const calling = (f: Fixture, threadId: string) => {
  let made = 0

  return Effect.fnUntraced(function* (call: string) {
    made += 1
    yield* f.send(threadId, call)

    return callsIn(yield* f.transcript(threadId, callsSettled(made))).at(-1)
  })
}

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
)

const picturedClaims = (f: Fixture, threadId: string, pictures: number) =>
  reportWhen(
    f,
    threadId,
    (report) => (report?.report.checked.flatMap(picturesOf) ?? []).length === pictures,
  ).pipe(Effect.map((report) => report?.report.checked ?? []))

const pictureRead = (f: Fixture, id: string) =>
  f.client
    .ReadReportPicture({ id })
    .pipe(Effect.match({ onFailure: () => "gone", onSuccess: ({ mediaType }) => mediaType }))

describe("A Thread's Report", () => {
  it.live(
    "shows on the Thread, is replaced by the next, and is outdated once the branch moves on",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const thread = yield* f.start("Say hello")
        yield* f.transcript(thread.id, settled(1))
        const head = commitIn(f.worktree(thread.id))
        const fromThread = callsFrom(f, thread.id)

        assert.deepStrictEqual(yield* fromThread(writingReport(greeted)), {
          status: "done",
          text: replied(`Glass keeps your Report, written at commit ${head}.`),
        })

        const first = yield* reportWhen(f, thread.id, (report) => report !== null)
        assert.deepStrictEqual(
          [first?.outdated, first?.report.commit, first?.report.changed, first?.report.unchecked],
          [false, head, greeted.changed, greeted.unchecked],
        )

        const twice = "The greeting names the user twice."

        assert.strictEqual(
          (yield* fromThread(writingReport({ ...greeted, changed: twice, unchecked: [] }))).text,
          replied(
            `Glass keeps your Report, written at commit ${head}. It replaced your last Report.`,
          ),
        )

        const second = yield* reportWhen(f, thread.id, (report) => report?.report.changed === twice)

        assert.deepStrictEqual([second?.outdated, second?.report.unchecked], [false, []])

        commitIn(f.worktree(thread.id))
        yield* finishTurn(f, thread, 4)

        const outdated = yield* reportWhen(f, thread.id, (report) => report?.outdated === true)
        assert.strictEqual(outdated?.report.changed, twice)
      }),
  )

  it.live(
    "attaches PNG files from the Thread's folder as pictures, refuses other files, and keeps only the last Report's",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const thread = yield* f.start("Say hello")
        yield* f.transcript(thread.id, settled(1))
        const folder = f.worktree(thread.id)
        writeFileSync(join(folder, "before.png"), png)
        writeFileSync(join(folder, "after.png"), png)
        writeFileSync(join(folder, "notes.txt"), "Not a picture\n")
        const call = calling(f, thread.id)

        const refused = calledBy(
          yield* call(
            writingReport({
              ...greeted,
              checked: [{ ...greeted.checked[0]!, before: "notes.txt" }],
            }),
          ),
        )

        assert.deepStrictEqual(refused, {
          status: "failed",
          text: "notes.txt isn't a PNG picture. Attach PNG files you saved in .glass/.",
        })

        yield* call(
          writingReport({
            ...greeted,
            checked: [{ ...greeted.checked[0]!, before: "before.png", after: "after.png" }],
          }),
        )
        const [first] = yield* picturedClaims(f, thread.id, 2)

        assert.deepStrictEqual(
          yield* Effect.forEach([first?.before, first?.after], (id) => pictureRead(f, id!)),
          ["image/png", "image/png"],
        )

        yield* call(writingReport(greeted))
        yield* reportWhen(
          f,
          thread.id,
          (report) => report?.report.checked.every(({ after }) => after === undefined) ?? false,
        )

        assert.deepStrictEqual(
          yield* Effect.forEach([first?.before, first?.after], (id) => pictureRead(f, id!)),
          ["gone", "gone"],
        )
      }),
  )

  it.live("reads a Thread's branch again when its Report is watched after Glass restarts", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.start("Say hello")
      yield* f.transcript(thread.id, settled(1))
      yield* callsFrom(f, thread.id)(writingReport(greeted))
      const restarted = yield* f.restart
      commitIn(f.worktree(thread.id))

      yield* until(
        restarted.WatchThreadReport({ threadId: thread.id }),
        (report) => report?.outdated === true,
      )
    }),
  )

  it.live(
    "is written by a Thread in a Sandbox, stamped at its branch's head there, with a picture from its folder",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const thread = yield* f.startSandbox("Say hello")
        yield* f.transcript(thread.id, settled(1))
        const checkout = f.sandboxes.checkout(thread.id)
        const head = commitIn(checkout)
        writeFileSync(join(checkout, "after.png"), png)

        yield* calling(
          f,
          thread.id,
        )(writingReport({ ...greeted, checked: [{ ...greeted.checked[0]!, after: "after.png" }] }))

        const report = yield* reportWhen(f, thread.id, (shown) => shown !== null)
        const after = report?.report.checked[0]?.after

        assert.deepStrictEqual(
          [report?.report.commit, report?.outdated, yield* pictureRead(f, after!)],
          [head, false, "image/png"],
        )
      }),
  )

  it.live(
    "reaches the Lead in the Update for a Thread it started, or the Update carries its last message",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const lead = yield* f.startLead("The greeting.")
        const fromLead = callsFrom(f, lead.id)
        yield* fromLead(filing("Greet in French"))

        const reporting = createdBy(
          yield* fromLead(glassCall("create_thread", forIssue("hold:reporting", 1))),
        )

        const silent = createdBy(
          yield* fromLead(glassCall("create_thread", forIssue("hold:silent", 1))),
        )

        yield* f.transcript(reporting.id, holding)
        yield* f.transcript(silent.id, holding)
        commitIn(f.worktree(reporting.id))
        commitIn(f.worktree(silent.id))
        yield* f.release("reporting")
        yield* f.release("silent")
        yield* f.transcript(reporting.id, settled(1))
        yield* f.transcript(silent.id, settled(1))
        writeFileSync(join(f.worktree(reporting.id), "after.png"), png)
        const fromReporting = callsFrom(f, reporting.id)
        yield* fromReporting(
          writingReport({
            ...greeted,
            checked: [{ ...greeted.checked[0]!, after: "after.png" }],
          }),
        )

        const turns = yield* f.transcript(
          lead.id,
          (all) =>
            lastTold(all, reporting)?.report !== undefined && lastTold(all, silent) !== undefined,
        )

        assert.deepStrictEqual(
          [
            lastTold(turns, reporting)?.report?.report.changed,
            lastTold(turns, reporting)?.lastMessage,
            lastTold(turns, silent)?.report,
            lastTold(turns, silent)?.lastMessage,
          ],
          [greeted.changed, undefined, undefined, "Reply to: hold:silent"],
        )

        const picture = lastTold(turns, reporting)?.report?.report.checked[0]?.after
        assert.isDefined(picture)
        yield* fromReporting(writingReport(greeted))
        yield* picturedClaims(f, reporting.id, 0)
        assert.strictEqual(yield* pictureRead(f, picture), "image/png")
      }),
  )
})
