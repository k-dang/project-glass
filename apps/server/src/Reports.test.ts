import { assert, describe, it } from "@effect/vitest"
import {
  NoReport,
  type ReportInput,
  type Thread,
  type ThreadReport,
  type Turn,
} from "@glass/contracts"
import { Effect, Option, Predicate, Schema, Stream } from "effect"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { answeringBrowserPanes } from "../test/browserPane"
import { VIEWER } from "../test/fakePullRequest"
import { gitIn } from "../test/gitRepositories"
import { inboxWhen, issueItem } from "../test/inboxWhen"
import {
  askingToMerge,
  calledBy,
  callsFrom,
  callsIn,
  callsSettled,
  createdBy,
  type Fixture,
  filing,
  forIssue,
  glassCall,
  glassCalls,
  holding,
  reportWhen,
  settled,
  startedWorkTold,
  threadsFixture,
  writingReport,
} from "../test/threadsFixture"
import { issuePullRequestFor } from "../test/threadWithPullRequest"

const greeted: ReportInput = {
  changed: "The greeting now names the user.",
  checked: [{ claim: "The greeting names the user.", how: "Ran the greeter with a name." }],
  unchecked: [{ claim: "Names with accents.", why: "No test data has one." }],
}

const written = (report: ThreadReport | null | undefined) =>
  report != null && Predicate.isTagged(report, "Written") ? report : undefined

const commitIn = (folder: string, file: string) => {
  writeFileSync(join(folder, file), `${file}\n`)
  gitIn(folder, "add", file)
  gitIn(folder, "commit", "--quiet", "-m", `Add ${file}`)

  return gitIn(folder, "rev-parse", "HEAD")
}

const replied = (message: string) => JSON.stringify({ message })

const finishTurn = Effect.fnUntraced(function* (f: Fixture, thread: Thread, turns: number) {
  yield* f.send(thread.id, "Say hello")
  yield* f.transcript(thread.id, settled(turns))
})

const decodeContent = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) }))),
)

const pictureIdIn = (turn: Turn | undefined) => {
  const [called] = glassCalls(turn) ?? []
  const texts = decodeContent(called?.output).flatMap(({ text }) => text ?? [])

  return /Picture id ([\da-f-]+)\./.exec(texts.join())?.[1]
}

const finishedTold = (turns: ReadonlyArray<Turn>) =>
  startedWorkTold(turns).flatMap(({ event }) =>
    Predicate.isTagged(event, "ThreadFinished") ? [event] : [],
  )

const lastTold = (turns: ReadonlyArray<Turn>, thread: Thread) =>
  finishedTold(turns).findLast(({ threadId }) => threadId === thread.id)?.report

const calling = (f: Fixture, threadId: string) => {
  let made = 0

  return Effect.fnUntraced(function* (call: string) {
    made += 1
    yield* f.send(threadId, call)

    return callsIn(yield* f.transcript(threadId, callsSettled(made))).at(-1)
  })
}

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
        const head = commitIn(f.worktree(thread.name), "greeting.txt")
        const fromThread = callsFrom(f, thread.id)

        assert.deepStrictEqual(yield* fromThread(writingReport(greeted)), {
          status: "done",
          text: replied(`Glass keeps your Report, written at commit ${head}.`),
        })

        const first = written(yield* reportWhen(f, thread.id, (report) => !!written(report)))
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

        const second = written(
          yield* reportWhen(f, thread.id, (report) => written(report)?.report.changed === twice),
        )

        assert.deepStrictEqual([second?.outdated, second?.report.unchecked], [false, []])

        commitIn(f.worktree(thread.name), "farewell.txt")
        yield* finishTurn(f, thread, 4)

        const outdated = yield* reportWhen(f, thread.id, (report) => !!written(report)?.outdated)
        assert.strictEqual(written(outdated)?.report.changed, twice)
      }),
  )

  it.live(
    "says a Thread with changes has none, and shows nothing for a Thread whose branch has only empty commits",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const thread = yield* f.start("Say hello")
        yield* f.transcript(thread.id, settled(1))
        const draft = join(f.worktree(thread.name), "draft.txt")

        writeFileSync(draft, "hello\n")
        yield* finishTurn(f, thread, 2)

        assert.deepStrictEqual(
          yield* reportWhen(f, thread.id, (report) => report !== null),
          NoReport.make({}),
        )

        rmSync(draft)
        gitIn(f.worktree(thread.name), "commit", "--quiet", "--allow-empty", "-m", "Nothing")
        yield* finishTurn(f, thread, 3)

        assert.isNull(yield* reportWhen(f, thread.id, (report) => report === null))
      }),
  )

  it.live(
    "attaches pictures by the ids screenshot_browser returned, refuses others, and drops the ones no Report keeps",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        yield* answeringBrowserPanes(f)
        const thread = yield* f.start("Say hello")
        yield* f.transcript(thread.id, settled(1))
        const call = calling(f, thread.id)

        yield* call(glassCall("open_browser", { url: f.baseUrl }))
        const before = pictureIdIn(yield* call(glassCall("screenshot_browser", {})))
        const after = pictureIdIn(yield* call(glassCall("screenshot_browser", {})))
        const dropped = pictureIdIn(yield* call(glassCall("screenshot_browser", {})))
        assert.isDefined(before)
        assert.isDefined(after)
        assert.isDefined(dropped)

        const refused = calledBy(
          yield* call(
            writingReport({
              ...greeted,
              checked: [{ ...greeted.checked[0]!, before: "not-a-picture" }],
            }),
          ),
        )

        assert.deepStrictEqual(refused, {
          status: "failed",
          text: "Glass keeps no picture of yours with the id not-a-picture. Attach only ids from the last 20 pictures screenshot_browser returned since your last Report, or ones that Report attached.",
        })

        const pictured = { ...greeted.checked[0]!, before: before, after: after }
        yield* call(writingReport({ ...greeted, checked: [pictured] }))

        assert.deepStrictEqual(
          yield* Effect.forEach([before, after, dropped], (id) => pictureRead(f, id)),
          ["image/png", "image/png", "gone"],
        )

        yield* call(
          writingReport({
            ...greeted,
            checked: [{ claim: pictured.claim, how: pictured.how, after: after }],
          }),
        )

        assert.deepStrictEqual(yield* Effect.forEach([before, after], (id) => pictureRead(f, id)), [
          "gone",
          "image/png",
        ])

        yield* call(writingReport(greeted))

        assert.strictEqual(yield* pictureRead(f, after), "gone")
      }),
  )

  it.live(
    "keeps the picture a Thread in a Sandbox takes of its Browser pane, and attaches it to its Report",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        yield* answeringBrowserPanes(f)
        const thread = yield* f.startSandbox()
        yield* f.transcript(thread.id, settled(1))
        const call = calling(f, thread.id)

        yield* call(glassCall("open_browser", { url: f.baseUrl }))
        const taken = pictureIdIn(yield* call(glassCall("screenshot_browser", {})))
        assert.isDefined(taken)

        yield* call(
          writingReport({ ...greeted, checked: [{ ...greeted.checked[0]!, after: taken }] }),
        )

        assert.strictEqual(yield* pictureRead(f, taken), "image/png")
        assert.deepStrictEqual(
          written(
            yield* reportWhen(f, thread.id, (report) => written(report) !== undefined),
          )?.report.checked.map(({ after }) => after),
          [taken],
        )
      }),
  )

  it.live("reads a Thread's branch again when its Report is watched after Glass restarts", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.start("Say hello")
      yield* f.transcript(thread.id, settled(1))
      const restarted = yield* f.restart
      writeFileSync(join(f.worktree(thread.name), "draft.txt"), "hello\n")

      assert.deepStrictEqual(
        yield* restarted.WatchThreadReport({ threadId: thread.id }).pipe(
          Stream.filter((report) => report !== null),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        ),
        NoReport.make({}),
      )
    }),
  )

  it.live("is written by a Thread in a Sandbox, stamped at its branch's head there", () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.startSandbox("Say hello")
      yield* f.transcript(thread.id, settled(1))
      const head = commitIn(f.sandboxes.checkout(thread.id), "greeting.txt")

      yield* callsFrom(f, thread.id)(writingReport(greeted))

      const report = yield* reportWhen(f, thread.id, (shown) => !!written(shown))
      assert.deepStrictEqual(
        [written(report)?.report.commit, written(report)?.outdated],
        [head, false],
      )
    }),
  )

  it.live(
    "reaches the Lead in the Update for a Thread it started, or the Update says there is none",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const lead = yield* f.startLead("The greeting.")
        const fromLead = callsFrom(f, lead.id)
        yield* fromLead(filing("Greet in French"))

        const reporting = createdBy(
          (yield* fromLead(glassCall("create_thread", forIssue("hold:reporting", 1)))).text,
        )

        const silent = createdBy(
          (yield* fromLead(glassCall("create_thread", forIssue("hold:silent", 1)))).text,
        )

        yield* f.transcript(reporting.id, holding)
        yield* f.transcript(silent.id, holding)
        commitIn(f.worktree(reporting.name), "bonjour.txt")
        commitIn(f.worktree(silent.name), "salut.txt")
        yield* f.release("reporting")
        yield* f.release("silent")
        yield* f.transcript(reporting.id, settled(1))
        yield* f.transcript(silent.id, settled(1))
        yield* callsFrom(f, reporting.id)(writingReport(greeted))

        const turns = yield* f.transcript(
          lead.id,
          (all) =>
            written(lastTold(all, reporting)) !== undefined && lastTold(all, silent) !== undefined,
        )

        assert.deepStrictEqual(
          [written(lastTold(turns, reporting))?.report.changed, lastTold(turns, silent)],
          [greeted.changed, NoReport.make({})],
        )
      }),
  )

  it.live(
    "shows beside a merge ask the Report written last by a Thread of the Issue whose PR it is",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
        const lead = yield* f.startLead("The greeting.")
        const fromLead = callsFrom(f, lead.id)
        yield* fromLead(filing("Greet in French"))

        const { thread: first, pullRequest } = yield* issuePullRequestFor(f, fromLead, 1, 7, {
          author: VIEWER.login,
        })

        const second = createdBy(
          (yield* fromLead(glassCall("create_thread", forIssue("hold:second", 1)))).text,
        )

        const outside = yield* f.start("hold:outside")

        for (const [thread, gate] of [
          [second, "second"],
          [outside, "outside"],
        ] as const) {
          yield* f.transcript(thread.id, holding)
          gitIn(
            f.worktree(thread.name),
            "switch",
            "--quiet",
            "--ignore-other-worktrees",
            pullRequest.headBranch,
          )
          yield* f.release(gate)
          yield* f.transcript(thread.id, settled(1))
        }

        yield* f.client.ListPullRequests()

        for (const thread of [second, first, outside])
          yield* callsFrom(f, thread.id)(writingReport(greeted))

        yield* fromLead(
          askingToMerge(1, pullRequest, { base: pullRequest.base.sha, head: pullRequest.head.sha }),
        )

        const items = yield* inboxWhen(f.client, (shown) => !!issueItem(shown, lead.id)?.merge)
        assert.strictEqual(issueItem(items, lead.id)?.merge?.threadId, first.id)
      }),
  )
})
