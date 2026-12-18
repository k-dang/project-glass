import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { CLI_FILE, CliEndpoint, RPC_PATH, repositoryKey, Turn } from "@glass/contracts"
import { Console, Effect, Fiber, Schema } from "effect"
import { Command } from "effect/cli"
import { TestConsole } from "effect/testing"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import { glass } from "../../cli/src/glass"
import { gitIn } from "../test/gitRepositories"
import { isolatedHome, LAUNCH_TOKEN, RENDERER_ORIGIN, restartableBackend } from "../test/harness"
import { holding, repository, threadsFixture } from "../test/threadsFixture"

const run = Command.runWith(glass, { version: "test" })

const cli = Effect.fnUntraced(function* (...args: string[]) {
  const terminal = yield* TestConsole.make

  yield* run(args).pipe(
    Effect.provideService(Console.Console, terminal),
    Effect.provide(NodeServices.layer),
    Effect.scoped,
  )

  return (yield* terminal.logLines).join("\n")
})

const status = (url: string, headers: Record<string, string>) =>
  Effect.promise(() => fetch(url, { headers })).pipe(Effect.map((response) => response.status))

it.live("accepts the owner's CLI only on RPC without an Origin, for one backend launch", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    vi.stubEnv("GLASS_HOME", home)
    const path = join(home, ".project-glass", CLI_FILE)
    const backend = yield* restartableBackend({}, home)
    const endpoint = Schema.decodeSync(CliEndpoint)(readFileSync(path, "utf8"))
    const authorization = `Bearer ${endpoint.token}`

    assert.notStrictEqual(endpoint.token, LAUNCH_TOKEN)
    assert.strictEqual(yield* cli("status"), "Connected to Glass.")

    assert.strictEqual(yield* status(backend.baseUrl + "/health", { authorization }), 401)
    assert.strictEqual(
      yield* status(backend.baseUrl + RPC_PATH, { authorization, origin: RENDERER_ORIGIN }),
      401,
    )

    yield* backend.quit
    assert.isFalse(existsSync(path))
    const next = yield* backend.restart

    assert.strictEqual(yield* status(next.baseUrl + RPC_PATH, { authorization }), 401)
    assert.strictEqual(yield* cli("--json", "status"), '{"connected":true}')

    const current = Schema.decodeSync(CliEndpoint)(readFileSync(path, "utf8"))
    writeFileSync(path, Schema.encodeSync(CliEndpoint)({ ...current, id: endpoint.id }))
    const error = yield* Effect.flip(cli("todos"))
    assert.strictEqual(error._tag, "CliProblem")
  }),
)

it.live("resolves a PR number from a GitHub remote and respects an explicit repository", () =>
  Effect.gen(function* () {
    const { github, home, clone, client } = yield* threadsFixture
    vi.stubEnv("GLASS_HOME", home)
    vi.stubEnv("GIT_DIR", join(clone.checkout, ".git"))
    gitIn(clone.checkout, "remote", "set-url", "origin", "https://othergithub.com/other/fork.git")
    gitIn(clone.checkout, "remote", "add", "upstream", "git@github.com:Glass-Demo/Greeter.git")

    const seed = {
      number: 7,
      base: { sha: "b0", files: {} },
      head: { sha: "h1", files: { "README.md": "Hello" } },
    }

    github.seedPullRequest({
      ...seed,
      owner: repository.owner,
      repo: repository.repo,
      title: "From upstream",
    })
    github.seedPullRequest({ ...seed, owner: "other", repo: "fork", title: "From the fork" })

    assert.include(yield* cli("pr", "show", "7"), "glass-demo/greeter#7  From upstream")
    gitIn(
      clone.checkout,
      "remote",
      "set-url",
      "origin",
      "https://github.com/invalid_owner/fork.git",
    )
    const linked = yield* client.LinkLocalCheckout({ path: clone.checkout })
    assert.deepStrictEqual(linked.repository, repository)
    assert.include(yield* cli("pr", "show", "7"), "glass-demo/greeter#7  From upstream")
    assert.include(yield* cli("pr", "show", "7", "-R", "other/fork"), "other/fork#7  From the fork")
  }),
)

const result = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      threadId: Schema.String,
      turn: Turn,
      queued: Schema.Int,
    }),
  ),
)

it.live("follows queued work through the next Turn and stops work as the user", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    vi.stubEnv("GLASS_HOME", f.home)
    yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

    const id = yield* cli(
      "thread",
      "start",
      "--repo",
      repositoryKey(repository),
      "--harness",
      "pi",
      "hold:first",
    )

    yield* f.transcript(id, holding)

    const sent = yield* cli("thread", "send", id, "Second Turn", "--wait", "--json").pipe(
      Effect.forkChild,
    )

    yield* f.watch(id, (current) => current.queued.length === 1)
    yield* f.release("first")

    const finished = result(yield* Fiber.join(sent))
    assert.strictEqual(finished.threadId, id)
    assert.strictEqual(finished.turn.message, "Second Turn")
    assert.strictEqual(finished.turn.ended?.ending._tag, "Done")

    yield* cli("thread", "send", id, "hold:second")
    yield* f.transcript(id, (turns) => holding(turns.slice(-1)))
    yield* cli("thread", "send", id, "Still queued")
    yield* cli("thread", "stop", id)
    const stopped = result(yield* cli("thread", "wait", id, "--json"))
    assert.strictEqual(stopped.turn.ended?.ending._tag, "Stopped")
    assert.strictEqual(stopped.queued, 1)
  }),
)
