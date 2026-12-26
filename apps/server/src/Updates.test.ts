import { assert, it } from "@effect/vitest"
import {
  ChecksWaitEndedEvent,
  ChecksFailedEvent,
  MergeConflictEvent,
  PullRequestRef,
} from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { VIEWER } from "../test/fakePullRequest"
import {
  eventsTool,
  fail,
  failed,
  failedRuns,
  kindsTold,
  minutesFromNow,
  rerun,
  subscribe,
  subscribedThread,
  told,
} from "../test/pullRequestUpdates"
import { glassCall, holding, lastSettled, settled, threadsFixture } from "../test/threadsFixture"
import { greeterPullRequest, pullRequestFor } from "../test/threadWithPullRequest"

it.live("delivers the first CI result for the requested head once the Thread is idle", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
    const head = "a".repeat(40)

    const { thread, pullRequest } = yield* pullRequestFor(f, 7, undefined, {
      head: { sha: head, files: {} },
      checks: "PENDING",
    })

    yield* f.send(
      thread.id,
      glassCall("wait_for_checks", {
        pullRequest: { owner: "glass-demo", repo: "greeter", number: 7 },
        head,
        deadline: yield* minutesFromNow(60),
        note: "Report the result",
      }),
    )
    yield* f.transcript(thread.id, settled(2))
    yield* f.send(thread.id, "hold:busy")
    yield* f.transcript(thread.id, holding)
    pullRequest.checks = "SUCCESS"
    yield* f.client.ListPullRequests()
    pullRequest.checks = "FAILURE"
    yield* f.client.ListPullRequests()
    yield* f.release("busy")
    const turns = yield* f.transcript(thread.id, settled(4))
    const context = turns.at(-1)?.context
    assert(Predicate.isTagged(context, "Update"))
    assert.deepStrictEqual(
      context.subscriptions.flatMap(({ events }) => events.map(({ event }) => event)),
      [
        ChecksWaitEndedEvent.make({
          pullRequest: greeter(7),
          head,
          outcome: "passed",
          observedHead: head,
        }),
      ],
    )
  }),
)

const greeter = (number: number) =>
  new PullRequestRef({ owner: "glass-demo", repo: "greeter", number })

it.live(
  "waits until the Thread is idle, lets a Queued message go first, never steers the running Turn, and carries every Event since in order",
  () =>
    Effect.gen(function* () {
      const f = yield* subscribedThread("Keep it green", ["ChecksFailed", "MergeConflict"])

      yield* f.send(f.thread.id, "hold:busy")
      yield* f.transcript(f.thread.id, holding)

      fail(f.pullRequest, failed("lint"))
      yield* f.client.ListPullRequests()
      f.pullRequest.mergeable = "CONFLICTING"
      yield* f.client.ListPullRequests()
      yield* f.send(f.thread.id, "Queued first")
      yield* f.release("busy")
      const turns = yield* f.transcript(f.thread.id, settled(5))

      assert.deepStrictEqual(
        turns.slice(2).map((turn) => [turn.message, told(turn)?.[0]?.events]),
        [
          ["hold:busy", undefined],
          ["Queued first", undefined],
          [
            "",
            [
              ChecksFailedEvent.make({
                pullRequest: greeter(7),
                head: "h7",
                checks: [{ name: "lint", url: "https://ci.test/lint/1" }],
              }),
              MergeConflictEvent.make({ pullRequest: greeter(7), base: "b0" }),
            ],
          ],
        ],
      )
      assert.isFalse(
        turns.some(({ parts }) => parts.some((part) => Predicate.isTagged(part, "Steer"))),
      )
    }),
)

it.live("sends Updates to Threads on both Agent harnesses, and in a Sandbox", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
    const lint = f.github.seedPullRequest(greeterPullRequest(7, "feature/lint"))
    const tests = f.github.seedPullRequest(greeterPullRequest(8, "feature/tests"))
    const dependency = f.github.seedPullRequest(greeterPullRequest(9, "feature/dependency"))

    const pi = yield* f.start(subscribe("Keep it green", lint))

    const claude = yield* f.start(subscribe("Keep it green", tests), {
      harness: "claude-code",
      model: null,
      effort: null,
    })

    const sandboxed = yield* f.startSandbox(subscribe("Rebase onto it", dependency))

    for (const thread of [pi, claude, sandboxed]) yield* f.transcript(thread.id, settled(1))

    yield* f.client.ListPullRequests()

    fail(lint, failed("lint"))
    fail(tests, failed("test"))
    dependency.mergeable = "CONFLICTING"
    yield* f.client.ListPullRequests()
    const [, onPi] = yield* f.transcript(pi.id, settled(2))
    const [, onClaude] = yield* f.transcript(claude.id, settled(2))
    const [, inSandbox] = yield* f.transcript(sandboxed.id, settled(2))

    assert.deepStrictEqual(failedRuns(onPi), ["https://ci.test/lint/1"])
    assert.deepStrictEqual(failedRuns(onClaude), ["https://ci.test/test/1"])
    assert.deepStrictEqual(kindsTold(inSandbox), [["greeter#9", "MergeConflict"]])
  }),
)

it.live("after a restart sends nothing twice, and tells what happened while Glass was closed", () =>
  Effect.gen(function* () {
    const f = yield* subscribedThread()
    fail(f.pullRequest, failed("lint"))
    yield* f.client.ListPullRequests()
    yield* f.transcript(f.thread.id, settled(3))

    const restarted = yield* f.restartBackend
    yield* restarted.client.ListPullRequests()

    yield* restarted.client.SendMessage({
      threadId: f.thread.id,
      message: "Carry on",
      images: [],
      feedback: [],
    })

    const quiet = yield* f.transcript(f.thread.id, lastSettled("Carry on"), restarted.client)

    f.pullRequest.mergeable = "CONFLICTING"
    const again = yield* f.restartBackend
    yield* again.client.ListPullRequests()
    const turns = yield* f.transcript(f.thread.id, settled(5), again.client)

    assert.deepStrictEqual(quiet.map(kindsTold), [
      undefined,
      undefined,
      [["greeter#7", "ChecksFailed"]],
      undefined,
    ])
    assert.deepStrictEqual(kindsTold(turns[4]), [["greeter#7", "MergeConflict"]])
  }),
)

it.live("lets the Thread try again once the user steers an Update", () =>
  Effect.gen(function* () {
    const f = yield* subscribedThread("Keep it green\nduring-update:hold:fixing")
    const gate = join(f.home, "gates", "fixing")

    for (const run of [1, 2, 3]) {
      fail(f.pullRequest, failed("lint", run))
      yield* f.client.ListPullRequests()
      yield* f.transcript(
        f.thread.id,
        (turns) => turns.length === 2 + run && holding(turns.slice(-1)),
      )

      if (run === 3)
        yield* f.client.Steer({ threadId: f.thread.id, message: "Pin the linter", images: [] })

      yield* f.release("fixing")
      yield* f.transcript(f.thread.id, settled(2 + run))
      rmSync(gate)
      rerun(f.pullRequest)
      yield* f.client.ListPullRequests()
    }

    fail(f.pullRequest, failed("lint", 4))
    yield* f.client.ListPullRequests()
    yield* f.transcript(f.thread.id, (turns) => turns.length === 6 && holding(turns.slice(-1)))
    yield* f.release("fixing")
    const turns = yield* f.transcript(f.thread.id, settled(6))

    assert.deepStrictEqual(failedRuns(turns[5]), ["https://ci.test/lint/4"])
  }),
)

it.live(
  "sends an idle Thread what the user comments on its PR, past three in a row, and nothing its own agent posts",
  () =>
    Effect.gen(function* () {
      const f = yield* subscribedThread("Keep it green\nduring-update:hold:replying")
      const gate = join(f.home, "gates", "replying")
      const user = { author: VIEWER.login, authorAssociation: "OWNER" } as const

      f.pullRequest.addComment({
        ...user,
        bodyHtml: "From before the Subscription",
        createdAt: "2026-01-01T00:00:00Z",
      })

      const thread = { path: "src/greet.ts", line: 12 }

      const write = [
        (createdAt: string) =>
          f.pullRequest.addReviewThread({
            ...thread,
            comments: [{ ...user, bodyHtml: "Rename this", createdAt }],
          }),
        (createdAt: string) =>
          f.pullRequest.addComment({ ...user, bodyHtml: "Add a test", createdAt }),
        (submittedAt: string) =>
          f.pullRequest.addReview({
            ...user,
            state: "COMMENTED",
            bodyHtml: "Nearly there",
            submittedAt,
          }),
        (createdAt: string) =>
          f.pullRequest.addComment({ ...user, bodyHtml: "Now rebase", createdAt }),
      ]

      for (const [index, comment] of write.entries()) {
        comment(yield* minutesFromNow(index + 1))
        yield* f.client.ListPullRequests()
        yield* f.transcript(
          f.thread.id,
          (turns) => turns.length === 3 + index && holding(turns.slice(-1)),
        )

        f.pullRequest.addComment({ ...user, bodyHtml: `Done, round ${index}` })

        if (index % 2 === 0) yield* f.client.ListPullRequests()

        yield* f.release("replying")
        yield* f.transcript(f.thread.id, settled(3 + index))
        rmSync(gate)
        yield* f.client.ListPullRequests()
      }

      const { events } = yield* eventsTool(f)
      const turns = yield* f.transcript(f.thread.id, settled(6))

      const comments = turns
        .slice(2)
        .map((turn) =>
          told(turn)?.flatMap(({ events: carried }) =>
            carried.map((event) =>
              Predicate.isTagged(event, "UserComment")
                ? [event.body, event.reviewThread?.path ?? null]
                : event._tag,
            ),
          ),
        )

      assert.deepStrictEqual(comments, [
        [["Rename this", "src/greet.ts"]],
        [["Add a test", null]],
        [["Nearly there", null]],
        [["Now rebase", null]],
      ])
      assert.lengthOf(yield* events(), 4)
    }),
)
