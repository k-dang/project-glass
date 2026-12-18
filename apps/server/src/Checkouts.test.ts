import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import {
  type NoCredentials,
  PullRequestRef,
  repositoryKey,
  Revision,
  StaleRevision,
} from "@glass/contracts"
import {
  ConfigProvider,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Redacted,
  Scope,
} from "effect"
import { TestClock } from "effect/testing"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import { eventually } from "../test/eventually"
import { filesIn } from "../test/filesIn"
import { gitIn } from "../test/gitRepositories"
import { trafficMeter } from "../test/fakeGitRemote"
import { type FakeGitHub, startFakeGitHub } from "../test/fakeGitHub"
import { type FakePullRequest, type FakePullRequestSeed, VIEWER } from "../test/fakePullRequest"
import { isolatedHome, LAUNCH_TOKEN } from "../test/harness"
import { CheckoutFailure, Checkouts, repositoryLock } from "./Checkouts"
import { Git, GitFailed } from "./git"
import { gitBasicAuthorization } from "./gitEnv"
import { GitHubAuth } from "./github/GitHubAuth"
import { Deadlines, ServerConfig } from "./ServerConfig"

const reference = (pr: FakePullRequest) =>
  new PullRequestRef({ owner: pr.owner, repo: pr.repo, number: pr.number })

const revision = (pr: FakePullRequest) => new Revision({ base: pr.base.sha, head: pr.head.sha })

const fixture = Effect.fnUntraced(function* ({
  token = VIEWER.token,
  resolveToken = Effect.succeed({ token: Redacted.make(token), source: "GH_TOKEN" }),
  home: sharedHome,
  git = Git.layer,
}: {
  readonly token?: string
  readonly resolveToken?: GitHubAuth["Service"]["resolveToken"]
  readonly home?: string
  readonly git?: typeof Git.layer
} = {}) {
  const github = yield* startFakeGitHub({ git: true })
  const home = sharedHome ?? (yield* isolatedHome)
  vi.stubEnv("HOME", home)
  vi.stubEnv("USERPROFILE", home)

  const services = yield* Layer.build(
    Checkouts.layer.pipe(
      Layer.provide(
        Layer.succeed(GitHubAuth, GitHubAuth.of({ resolveToken, forgetToken: Effect.void })),
      ),
      Layer.provideMerge(git),
      Layer.provide(ServerConfig.layer),
      Layer.provide(NodeServices.layer),
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnvRecord({
            GLASS_PORT: "0",
            GLASS_TOKEN: LAUNCH_TOKEN,
            GLASS_HOME: home,
            GLASS_GIT_REMOTE: github.gitUrl,
          }),
        ),
      ),
    ),
  )

  const checkouts = Context.get(services, Checkouts)

  const checkout = (pr: FakePullRequest, requested = revision(pr)) =>
    checkouts.checkout(reference(pr), requested)

  const failure = (pr: FakePullRequest, requested = revision(pr)) =>
    Effect.flip(Effect.scoped(checkout(pr, requested)))

  return { github, home, checkout, failure, checkouts, git: Context.get(services, Git) }
})

const seed = (github: FakeGitHub, overrides: Partial<FakePullRequestSeed> = {}) =>
  github.seedPullRequest({
    base: { sha: "b0", files: { "greet.ts": "hello" } },
    head: { sha: "h1", files: { "greet.ts": "hello name", "docs/README.md": "greeting" } },
    ...overrides,
  })

const files = (directory: string) =>
  Object.fromEntries(
    filesIn(directory).map((path) => [path, readFileSync(join(directory, path), "utf8")]),
  )

const assertFailure = (
  error: CheckoutFailure | StaleRevision | NoCredentials,
  reason: CheckoutFailure["reason"],
) => {
  assert.instanceOf(error, CheckoutFailure)
  assert.strictEqual(error.reason, reason)
}

const cloneOf = (home: string, pr: FakePullRequest) =>
  join(home, ".project-glass", "repos", pr.owner, pr.repo)

it.live(
  "checks out the Revision's head as a git repository that diffs against the base, removed when its scope closes",
  () =>
    Effect.gen(function* () {
      const { github, checkout } = yield* fixture()
      const pr = seed(github)
      const scope = yield* Scope.make()

      const directory = yield* checkout(pr).pipe(Scope.provide(scope))

      assert.deepStrictEqual(files(directory), {
        "greet.ts": "hello name",
        "docs/README.md": "greeting",
      })
      assert.strictEqual(gitIn(directory, "rev-parse", "HEAD"), pr.head.sha)
      assert.strictEqual(gitIn(directory, "status", "--porcelain"), "")
      assert.include(gitIn(directory, "diff", `${pr.base.sha}...HEAD`), "+hello name")

      yield* Scope.close(scope, Exit.void)
      assert.isFalse(existsSync(directory))
    }),
)

it.live("a failed checkout never removes a destination it did not create", () =>
  Effect.gen(function* () {
    const { github, home, checkouts } = yield* fixture()
    const pr = seed(github)
    const folder = join(home, "held")
    const keep = join(folder, "notes.txt")
    yield* Effect.promise(() => mkdir(folder))
    yield* Effect.promise(() => writeFile(keep, "keep me"))

    const error = yield* Effect.flip(
      Effect.scoped(checkouts.checkoutInto(reference(pr), revision(pr), folder)),
    )

    assertFailure(error, "storage")
    assert.strictEqual(readFileSync(keep, "utf8"), "keep me")
  }),
)

it.live("discards a new checkout when its caller fails before accepting it", () =>
  Effect.gen(function* () {
    const { github, home, checkouts } = yield* fixture()
    const pr = seed(github)
    const folder = join(home, "review")

    const preparing = checkouts
      .checkoutInto(reference(pr), revision(pr), folder)
      .pipe(Effect.andThen(Effect.fail("review failed")), Effect.scoped)

    assert.strictEqual(yield* Effect.flip(preparing), "review failed")
    assert.isFalse(existsSync(folder))
  }),
)

it.live("retains the base and fills a blobless clone for an offline diff", () =>
  Effect.gen(function* () {
    const { github, home, checkout, git } = yield* fixture()
    const pr = seed(github)
    const clone = cloneOf(home, pr)
    const auth = `http.extraHeader=Authorization: ${gitBasicAuthorization(VIEWER.token)}`
    const remote = `${github.gitUrl}/${pr.owner}/${pr.repo}.git`
    const ref = `refs/pull/${pr.number}`

    yield* git.isolated(
      ["-c", auth, "clone", "--bare", "--quiet", "--filter=blob:none", remote, clone],
      {},
    )
    yield* git.isolated(["-C", clone, "-c", auth, "fetch", "--quiet", "origin", `${ref}/head`], {})
    assert.match(
      gitIn(clone, "rev-list", "--objects", "--missing=print", "FETCH_HEAD"),
      /^\?[0-9a-f]+$/m,
    )

    const directory = yield* checkout(pr)
    github.unavailableRepositories.add(`${pr.owner}/${pr.repo}`)

    assert.strictEqual(gitIn(clone, "rev-parse", `${ref}/base`), pr.base.sha)
    assert.strictEqual(gitIn(directory, "rev-parse", "HEAD^"), pr.base.sha)
    assert.strictEqual(gitIn(directory, "rev-parse", "HEAD"), pr.head.sha)
    assert.include(gitIn(directory, "diff", `${pr.base.sha}...HEAD`), "+hello name")
  }).pipe(Effect.scoped),
)

// Flaky: Timed out at 30s alongside the model checker on Windows, then passed on the same seed.
it.live.skipIf(process.platform === "win32")(
  "clones a repository once and only fetches for later checkouts",
  () =>
    Effect.gen(function* () {
      const { github, home, checkout } = yield* fixture()
      const first = seed(github)
      const second = seed(github, { head: { sha: "h2", files: { "farewell.ts": "bye" } } })

      yield* Effect.scoped(checkout(first))
      const marker = join(cloneOf(home, first), "kept-by-test")
      yield* Effect.promise(() => writeFile(marker, ""))

      const directory = yield* checkout(second)

      assert.deepStrictEqual(files(directory), { "farewell.ts": "bye" })
      assert.isTrue(existsSync(marker))
    }).pipe(Effect.scoped),
)

it.live("checks out one repository at a time and different repositories at once", () =>
  Effect.gen(function* () {
    const clones = trafficMeter()
    const release = yield* Deferred.make<never, GitFailed>()

    const { github, failure } = yield* fixture({
      git: Layer.mock(Git)({ isolated: () => clones.around(Deferred.await(release)) }),
    })

    const first = seed(github, { number: 1 })
    const second = seed(github, { number: 2 })
    const other = seed(github, { repo: "other" })

    const checkingOut = yield* Effect.forEach([first, second, other], (pr) => failure(pr), {
      concurrency: "unbounded",
    }).pipe(Effect.forkChild)

    yield* eventually(
      Effect.gen(function* () {
        assert.strictEqual(clones.inFlight, 2)
        assert.strictEqual(yield* repositoryLock.waiting(repositoryKey(first)), 1)
      }),
    )

    yield* Deferred.fail(
      release,
      new GitFailed({ args: ["clone"], code: 128, stderr: "Could not resolve host" }),
    )

    for (const error of yield* Fiber.join(checkingOut)) assertFailure(error, "unreachable")
  }),
)

it.live("authenticates git with the Connection's token without saving it", () =>
  Effect.gen(function* () {
    const { github, home, checkout } = yield* fixture()
    const pr = seed(github)

    yield* Effect.scoped(checkout(pr))

    const config = yield* Effect.promise(() => readFile(join(cloneOf(home, pr), "config"), "utf8"))
    assert.notInclude(config, VIEWER.token)
    assert.isFalse(existsSync(join(home, ".gitconfig")))
  }),
)

it.live("ignores git settings inherited from the backend's environment", () =>
  Effect.gen(function* () {
    const { github, checkout } = yield* fixture()
    const pr = seed(github)
    vi.stubEnv("GIT_CONFIG_PARAMETERS", `'url.http://127.0.0.1:9/.insteadof'='${github.gitUrl}/'`)

    const directory = yield* checkout(pr)

    assert.isTrue(existsSync(join(directory, "greet.ts")))
  }).pipe(Effect.scoped),
)

it.live("fetches from the configured remote after it changes", () =>
  Effect.gen(function* () {
    const before = yield* fixture()
    yield* Effect.scoped(before.checkout(seed(before.github)))

    const after = yield* fixture({ home: before.home })
    const pr = seed(after.github)
    before.github.unavailableRepositories.add(`${pr.owner}/${pr.repo}`)

    const directory = yield* after.checkout(pr)

    assert.isTrue(existsSync(join(directory, "greet.ts")))
  }).pipe(Effect.scoped),
)

it.live("fails as storage when Glass can't write its clones", () =>
  Effect.gen(function* () {
    const { github, home, failure } = yield* fixture()
    yield* Effect.promise(() => mkdir(join(home, ".project-glass"), { recursive: true }))
    yield* Effect.promise(() => writeFile(join(home, ".project-glass", "repos"), ""))

    assertFailure(yield* failure(seed(github)), "storage")
  }),
)

it.live("fails as refused access when GitHub refuses the token", () =>
  Effect.gen(function* () {
    const { github, failure } = yield* fixture({ token: "revoked-token" })
    const pr = seed(github)

    const error = yield* failure(pr)

    assertFailure(error, "access-refused")
  }),
)

it.live("fails as a stale Revision when the PR's head has moved on", () =>
  Effect.gen(function* () {
    const { github, failure } = yield* fixture()
    const pr = seed(github)
    const requested = revision(pr)
    pr.push({ head: { sha: "h2", files: { "greet.ts": "hi name" } } })

    const error = yield* failure(pr, requested)

    assert.instanceOf(error, StaleRevision)
  }),
)

it.live("fails as unreachable when the repository can't be found", () =>
  Effect.gen(function* () {
    const { github, failure } = yield* fixture()
    const pr = seed(github)
    github.unavailableRepositories.add(`${pr.owner}/${pr.repo}`)

    const error = yield* failure(pr)

    assertFailure(error, "unreachable")
  }),
)

it.live("fails as a failed fetch when GitHub errors", () =>
  Effect.gen(function* () {
    const { github, failure } = yield* fixture()
    const pr = seed(github)
    github.failNext("/git/", 500)

    const error = yield* failure(pr)

    assertFailure(error, "fetch-failed")
  }),
)

it.effect("times out a token lookup that never answers", () =>
  Effect.gen(function* () {
    const { checkoutMs } = yield* Deadlines
    const asked = yield* Deferred.make<void>()

    const { github, failure } = yield* fixture({
      resolveToken: Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never)),
    })

    const failing = yield* Effect.forkChild(failure(seed(github)))
    yield* Deferred.await(asked)
    yield* Effect.yieldNow
    yield* TestClock.adjust(checkoutMs)
    assertFailure(yield* Fiber.join(failing), "timeout")
  }),
)

it.effect("times out a slow fetch and checks out once it recovers", () =>
  Effect.gen(function* () {
    const { checkoutMs } = yield* Deadlines
    const { github, checkout, failure } = yield* fixture()

    const pr = seed(github)

    yield* Effect.scoped(checkout(pr))
    github.timingOutRepositories.add(`${pr.owner}/${pr.repo}`)
    const failing = yield* Effect.forkChild(failure(pr))
    yield* eventually(Effect.sync(() => assert.isAtLeast(github.gitTraffic.inFlight, 1)))
    yield* TestClock.adjust(checkoutMs)
    assertFailure(yield* Fiber.join(failing), "timeout")

    github.timingOutRepositories.clear()
    yield* Effect.scoped(checkout(pr))
  }),
)
