import { assert, it } from "@effect/vitest"
import { type EngineHarness, PullRequestRef, Revision, type TourState } from "@glass/contracts"
import { Array as Arr, Effect, Fiber, Schema, Stream } from "effect"
import { emptyCheckouts } from "../test/scriptedCheckouts"
import { startFakeGitHub } from "../test/fakeGitHub"
import { VIEWER } from "../test/fakePullRequest"
import { isolatedHome, LAUNCH_TOKEN, restartableBackend } from "../test/harness"
import { type ScriptedSettings, scriptedAgentRunners } from "../test/scriptedAgentRunners"
import { until } from "../test/until"
import { type TourAnswer, tourInstructions } from "./tourPrompt"
import { wideEvents } from "./wideEvents"

const answer = {
  intent: "Greet people by name.",
  chapters: [
    {
      title: "Name the greeting",
      explanation: "Use the supplied name.",
      files: [{ path: "greet.ts", summary: "Builds the greeting." }],
    },
  ],
  unplacedFiles: [],
}

const fixture = Effect.fnUntraced(function* ({
  git = false,
  ...settings
}: Partial<ScriptedSettings> & { readonly git?: boolean } = {}) {
  const runners = yield* scriptedAgentRunners({ reply: { answer }, ...settings })
  const github = yield* startFakeGitHub({ git })
  const home = yield* isolatedHome

  const pr = github.seedPullRequest({
    title: "Greet people",
    body: "Use the person's name.",
    base: { sha: "b0", files: { "greet.ts": "hello" } },
    head: {
      sha: "a".repeat(40),
      files: { "greet.ts": "hello name", "README.md": "greeting", "logo.png": "\0binary" },
    },
    changedFiles: [
      {
        path: "greet.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "@@ -1 +1 @@\n-hello\n+hello name",
      },
      { path: "README.md", status: "added" },
      { path: "logo.png", status: "added" },
    ],
  })

  const ref = new PullRequestRef({ owner: pr.owner, repo: pr.repo, number: pr.number })
  const revision = new Revision({ base: pr.base.sha, head: pr.head.sha })

  const env = {
    GH_TOKEN: VIEWER.token,
    GLASS_GITHUB_API_URL: github.url,
    GLASS_GIT_REMOTE: github.gitUrl,
  }

  const { client, restart } = yield* restartableBackend(env, home, {
    agentRunners: runners.layer,
    checkouts: git ? undefined : emptyCheckouts,
  })

  const state = (predicate: (state: TourState) => boolean) =>
    until(client.WatchTour({ pullRequest: ref }), predicate)

  return {
    runners,
    github,
    pr,
    ref,
    revision,
    client,
    state,
    restart: Effect.gen(function* () {
      const restarted = yield* restart

      return yield* until(restarted.client.WatchTour({ pullRequest: ref }))
    }),
    write: client.WriteTour({ pullRequest: ref, revision }),
    useHarness: (harness: EngineHarness) =>
      client.SetEngineSettings({
        feature: "tours",
        engineSettings: { harness, model: null, effort: null },
      }),
  }
})

const completed = (state: TourState) => state.job.status !== "writing"

it.live("writes a saved Tour from the requested Revision's PR material and checkout", () =>
  Effect.gen(function* () {
    const f = yield* fixture({ git: true })
    assert.deepStrictEqual(yield* f.state(() => true), { tour: null, job: { status: "idle" } })

    yield* f.write
    const state = yield* f.state((current) => current.tour !== null)

    assert.equal(state.tour?.intent, answer.intent)
    assert.deepStrictEqual(state.tour?.chapters, answer.chapters)
    assert.deepStrictEqual(state.tour?.revision, f.revision)
    assert.equal(state.job.status, "finished")
    const [run] = f.runners.runs
    assert.strictEqual(run?.task.instructions, tourInstructions)
    assert.includeMembers([...run!.files], ["greet.ts", "README.md"])
    assert.include(run?.task.prompt, "Greet people")
    assert.include(run?.task.prompt, "Use the person's name.")
    assert.include(run?.task.prompt, "+hello name")
  }),
)

it.live("persists generated diagrams, Before / afters, and callouts across a restart", () =>
  Effect.gen(function* () {
    const target = { path: "greet.ts", side: "new", startLine: 1, endLine: 1 } as const

    const diagram =
      "flowchart LR\n  old[Original greeting]:::removed -.-> new[Named greeting]:::added"

    const beforeAfter = {
      title: "How a greeting is built",
      lines: [
        { depth: 0, text: "Greet", change: "unchanged", target: null },
        { depth: 1, text: "Use the name", change: "added", target },
      ],
    } as const

    const rich: TourAnswer = {
      ...answer,
      diagram,
      chapters: [
        {
          ...answer.chapters[0]!,
          beforeAfter,
          callouts: [{ label: "The supplied name reaches the greeting.", target }],
        },
      ],
    }

    const f = yield* fixture({ reply: { answer: rich } })

    yield* f.write
    const saved = (yield* f.state(completed)).tour!
    assert.deepStrictEqual(saved.diagram, diagram)
    assert.deepStrictEqual(saved.chapters[0]?.beforeAfter, beforeAfter)
    assert.deepStrictEqual(saved.chapters[0]?.callouts, rich.chapters[0]?.callouts)

    assert.deepStrictEqual((yield* f.restart).tour, saved)
  }),
)

it.live(
  "cancels a running Tour and keeps the saved one after a failed replacement and restart",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture()
      yield* f.write
      const saved = yield* f.state((state) => state.tour !== null)
      yield* f.runners.configure({ reply: "hold" })
      yield* f.write
      yield* f.state((state) => state.job.status === "writing" && state.job.runner !== null)
      yield* f.runners.ran(2)

      yield* f.client.CancelTour({ pullRequest: f.ref })
      assert.deepStrictEqual((yield* f.state(completed)).tour, saved.tour)
      yield* f.runners.interrupted(1)

      yield* f.runners.configure({ reply: { fail: "unusable-output" } })
      yield* f.write
      const failed = yield* f.state(completed)
      assert.deepStrictEqual(failed.tour, saved.tour)
      assert.equal(failed.job.status, "failed")

      const restarted = yield* f.restart
      assert.deepStrictEqual(restarted.tour, saved.tour)
      assert.equal(
        restarted.job.status === "failed" && restarted.job.reason.reason,
        "unusable-output",
      )
    }),
)

it.live(
  "repairs invented, duplicate, omitted, and unplaced paths without rejecting coverage mistakes",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture({
        reply: {
          answer: {
            intent: "Cover every file.",
            chapters: [
              {
                title: "Greeting",
                explanation: "Changes behavior.",
                files: [
                  { path: "greet.ts", summary: "First placement." },
                  { path: "invented.ts", summary: "Drop this." },
                ],
              },
              {
                title: "Duplicate",
                explanation: "",
                files: [{ path: "greet.ts", summary: "Drop duplicate." }],
              },
              { title: "Context", explanation: "Keep this explanation.", files: [] },
            ],
            unplacedFiles: ["logo.png", "logo.png", "invented.ts", "greet.ts"],
          },
        },
      })

      yield* f.write
      const state = yield* f.state(completed)
      assert.deepStrictEqual(
        state.tour?.chapters.map((chapter) => [
          chapter.title,
          chapter.files.map((file) => file.path),
        ]),
        [
          ["Greeting", ["greet.ts"]],
          ["Context", []],
        ],
      )
      assert.deepStrictEqual(state.tour?.everythingElse, ["logo.png", "README.md"])
      assert.include(f.runners.runs[0]?.task.prompt, "logo.png")
    }),
)

it.live("reports a runner failure", () =>
  Effect.gen(function* () {
    const f = yield* fixture({ reply: { fail: "failed" } })
    yield* f.write

    const state = yield* f.state(completed)
    assert.equal(state.job.status === "failed" && state.job.reason.reason, "runner")
    assert.isNull(state.tour)
  }),
)

const TourUnit = Schema.Struct({
  event: Schema.Literal("Tour"),
  outcome: Schema.String,
  error: Schema.Struct({ tag: Schema.String, reason: Schema.String }),
  pr: Schema.String,
  head: Schema.String,
  harness: Schema.String,
  clone: Schema.String,
  checkout_ms: Schema.Number,
  agent_ms: Schema.Number,
})

const decodeTourUnit = Schema.decodeUnknownOption(Schema.fromJsonString(TourUnit))

it.live(
  "fails a Tour with no surviving Chapters, recording it as one unit of work without the launch token",
  () =>
    Effect.gen(function* () {
      const lines: Array<string> = []

      const revision = yield* Effect.gen(function* () {
        const f = yield* fixture({ git: true, reply: { answer: { ...answer, chapters: [] } } })
        yield* f.write
        const state = yield* f.state(completed)
        assert.equal(state.job.status === "failed" && state.job.reason.reason, "unusable-output")
        assert.isNull(state.tour)

        return f.revision
      }).pipe(Effect.scoped, Effect.provide(wideEvents("backend", (line) => lines.push(line))))

      const tours = Arr.getSomes(lines.map((line) => decodeTourUnit(line)))
      assert.lengthOf(tours, 1)
      const tour = tours[0]!

      assert.include(tour, {
        outcome: "failure",
        head: revision.head,
        clone: "new",
        harness: "claude-code",
      })
      assert.deepStrictEqual(tour.error, { tag: "TourFailure", reason: "unusable-output" })
      assert.isTrue(lines.some((line) => line.includes('"http.route":"/rpc"')))
      assert.isFalse(lines.some((line) => line.includes('"url.full"')))
      assert.isFalse(lines.some((line) => line.includes(LAUNCH_TOKEN)))
    }),
)

it.live("retries a runner that wasn't installed once it is", () =>
  Effect.gen(function* () {
    const f = yield* fixture({ reply: { answer }, ready: "not-installed" })
    yield* f.write
    const missing = yield* f.state(completed)
    assert.equal(missing.job.status === "failed" && missing.job.reason.reason, "not-ready")

    yield* f.runners.configure({ reply: { answer } })
    yield* f.write
    assert.equal((yield* f.state(completed)).tour?.intent, answer.intent)
  }),
)

it.live("rejects a Revision that changes during the GitHub file read", () =>
  Effect.gen(function* () {
    const f = yield* fixture({ git: true })
    f.github.beforeNext(`/repos/${f.pr.owner}/${f.pr.repo}/pulls/`, () =>
      f.pr.push({
        head: { sha: "h2", files: { "greet.ts": "new" } },
        changedFiles: [{ path: "greet.ts", status: "modified" }],
      }),
    )
    yield* f.write
    const state = yield* f.state(completed)
    assert.equal(state.job.status === "failed" && state.job.reason.reason, "stale-revision")
    assert.isEmpty(f.runners.runs)
    assert.isNull(state.tour)
  }),
)

it.live(
  "keeps jobs after subscribers leave and replaces a running job without publishing its result",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture({ reply: "hold" })

      const observer = yield* f.client
        .WatchTour({ pullRequest: f.ref })
        .pipe(Stream.runDrain, Effect.forkChild)

      yield* f.write
      yield* f.runners.ran(1)
      yield* Fiber.interrupt(observer)

      const second = f.github.seedPullRequest({
        base: { sha: "b0", files: {} },
        head: { sha: "h1", files: { "greet.ts": "hi" } },
        changedFiles: [{ path: "greet.ts", status: "added" }],
      })

      const other = new PullRequestRef({
        owner: second.owner,
        repo: second.repo,
        number: second.number,
      })

      yield* f.client.WriteTour({
        pullRequest: other,
        revision: new Revision({ base: second.base.sha, head: second.head.sha }),
      })
      yield* f.runners.ran(2)
      yield* f.runners.configure({ reply: { answer: { ...answer, intent: "Replacement wins." } } })
      yield* f.write
      yield* f.runners.interrupted(1)
      assert.equal((yield* f.state(completed)).tour?.intent, "Replacement wins.")
      yield* f.runners.release({ answer })

      const otherSaved = yield* until(f.client.WatchTour({ pullRequest: other }), completed)

      assert.equal(otherSaved.tour?.intent, answer.intent)
      assert.equal((yield* f.state(completed)).tour?.intent, "Replacement wins.")
    }),
)

it.live("uses the selected runner and never falls back after failure", () =>
  Effect.gen(function* () {
    const f = yield* fixture()
    yield* f.useHarness("pi")
    yield* f.write
    assert.equal((yield* f.state(completed)).tour?.intent, answer.intent)

    yield* f.runners.configure({ reply: { answer }, ready: "not-ready" })
    yield* f.useHarness("claude-code")
    yield* f.write
    const rejected = yield* f.state(completed)
    assert.equal(rejected.job.status === "failed" && rejected.job.reason.reason, "not-ready")

    yield* f.runners.configure({ reply: { fail: "unusable-output" } })
    yield* f.useHarness("pi")
    yield* f.write
    const invalid = yield* f.state(completed)
    assert.equal(invalid.job.status === "failed" && invalid.job.reason.reason, "unusable-output")

    assert.deepStrictEqual(f.runners.selections, ["pi", "claude-code", "pi"])
    assert.deepStrictEqual(
      f.runners.runs.map((run) => run.harness),
      ["pi", "pi"],
    )
  }),
)

it.live(
  "cancels a readiness check and reports a job running at a backend restart interrupted",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture({ reply: { answer }, ready: "hang" })
      yield* f.write
      yield* f.runners.selected(1)
      yield* f.client.CancelTour({ pullRequest: f.ref })
      assert.deepStrictEqual(yield* f.state(completed), {
        tour: null,
        job: { status: "cancelled" },
      })
      yield* f.runners.interrupted(1)

      yield* f.runners.configure({ reply: "hold" })
      yield* f.write
      yield* f.state((state) => state.job.status === "writing" && state.job.runner !== null)

      assert.deepStrictEqual(yield* f.restart, { tour: null, job: { status: "interrupted" } })
    }),
)

it.live(
  "rewrites a Tour for a newer Revision, streaming the old Tour until the replacement is saved",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture()
      yield* f.write
      const saved = (yield* f.state((state) => state.tour !== null)).tour!
      f.pr.push({
        head: { sha: "h2", files: { "greet.ts": "hello there", "new.ts": "new" } },
        changedFiles: [
          {
            path: "greet.ts",
            status: "modified",
            additions: 1,
            deletions: 1,
            patch: "@@ -1 +1 @@\n-hello\n+hello there",
          },
          { path: "new.ts", status: "added" },
        ],
      })
      yield* f.runners.configure({ reply: "hold" })

      const states = yield* f.client.WatchTour({ pullRequest: f.ref }).pipe(
        Stream.takeUntil((state) => state.tour?.intent === "Rewritten."),
        Stream.runCollect,
        Effect.forkChild,
      )

      const requested = new Revision({ base: f.pr.base.sha, head: f.pr.head.sha })
      yield* f.client.WriteTour({ pullRequest: f.ref, revision: requested })
      yield* f.runners.ran(2)
      f.pr.push({ head: { sha: "h3", files: { "greet.ts": "later" } } })
      yield* f.runners.release({
        answer: {
          ...answer,
          intent: "Rewritten.",
          chapters: [
            { ...answer.chapters[0]!, files: [{ path: "new.ts", summary: "Adds a file." }] },
          ],
        },
      })
      const streamed = yield* Fiber.join(states)
      const rewritten = streamed.at(-1)!

      for (const state of streamed.slice(0, -1)) assert.deepStrictEqual(state.tour, saved)
      assert.isTrue(
        streamed.some((state) => state.job.status === "writing" && state.job.runner === null),
      )
      assert.isTrue(
        streamed.some((state) => state.job.status === "writing" && state.job.runner !== null),
      )
      assert.deepStrictEqual(rewritten.job, { status: "finished" })
      assert.deepStrictEqual(rewritten.tour?.revision, requested)
      assert.isAbove(rewritten.tour!.writtenAt.epochMilliseconds, saved.writtenAt.epochMilliseconds)

      assert.deepStrictEqual(yield* f.restart, {
        tour: rewritten.tour,
        job: { status: "finished" },
      })
    }),
)
