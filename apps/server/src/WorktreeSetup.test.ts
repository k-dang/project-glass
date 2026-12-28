import { assert, it } from "@effect/vitest"
import type { Turn } from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { isRunning, killProcess } from "../test/agentHostProcesses"
import { isolatedHome } from "../test/harness"
import {
  repository,
  scriptedHost,
  settled,
  threadsFixture,
  threadsFixtureWith,
} from "../test/threadsFixture"

const fixtureOn = (threads: typeof threadsFixture) =>
  Effect.gen(function* () {
    const f = yield* threads
    const script = join(f.home, "setup.mjs")

    yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

    return {
      ...f,
      setUpWith: (source: string) =>
        Effect.suspend(() => {
          writeFileSync(script, source)

          return f.client.SetSetupCommand({ repository, command: `node "${script}"` })
        }),
    }
  })

const fixture = fixtureOn(threadsFixture)

const appending = `
  import { appendFileSync } from "node:fs"
  appendFileSync("setup.log", "ran\\n")
  console.log("installed")
`

const textIn = (turn: Turn | undefined) =>
  turn?.parts.flatMap((part) => (Predicate.isTagged(part, "Text") ? [part.text] : [])).join("\n")

it.live("runs the setup command once, in the new worktree, before the first Turn", () =>
  Effect.gen(function* () {
    const f = yield* fixture
    const earlier = yield* f.start()
    yield* f.transcript(earlier.id, settled(1))
    yield* f.setUpWith(appending)

    const thread = yield* f.start()
    const [first] = yield* f.transcript(thread.id, settled(1))
    yield* f.send(thread.id, "Say hello again")
    yield* f.transcript(thread.id, settled(2))

    assert.equal(readFileSync(join(f.worktree(thread.id), "setup.log"), "utf8"), "ran\n")

    yield* f.send(earlier.id, "Say hello again")
    yield* f.transcript(earlier.id, settled(2))
    assert.isFalse(existsSync(join(f.worktree(earlier.id), "setup.log")))

    const restarted = yield* f.restart
    const { setup } = yield* f.watch(thread.id, ({ turns }) => settled(2)(turns), restarted)
    assert.deepInclude(setup, { turnId: first!.id, output: "installed" })
    assert.isNull(setup!.ended!.failure)
  }),
)

it.live("starts the agent anyway when the setup command fails, and tells it once", () =>
  Effect.gen(function* () {
    const f = yield* fixture
    yield* f.setUpWith(`console.error("no lockfile"); process.exitCode = 3`)

    const thread = yield* f.start()
    yield* f.transcript(thread.id, settled(1))
    yield* f.send(thread.id, "Say hello again")
    const [first, second] = yield* f.transcript(thread.id, settled(2))

    assert.equal(first?.ended?.ending._tag, "Done")
    assert.include(textIn(first), "failed with exit code 3")
    assert.include(textIn(first), "no lockfile")
    assert.notInclude(textIn(second), "glass_setup")
  }),
)

it.live("tells the agent of a failed setup on the next Turn when the first never reached it", () =>
  Effect.gen(function* () {
    const bundle = join(yield* isolatedHome, "agentHost.mjs")
    const f = yield* fixtureOn(threadsFixtureWith({ agentHostBundle: bundle }))
    yield* f.setUpWith(`process.exitCode = 3`)

    const thread = yield* f.start()
    const [refused] = yield* f.transcript(thread.id, settled(1))
    assert.equal(refused?.ended?.ending._tag, "Failed")

    symlinkSync(scriptedHost, bundle)
    yield* f.send(thread.id, "Say hello again")
    const [, next] = yield* f.transcript(thread.id, settled(2))
    assert.include(textIn(next), "failed with exit code 3")
  }),
)

it.live("kills the setup command when the Turn is stopped, and runs it again on the next", () =>
  Effect.gen(function* () {
    const f = yield* fixture
    yield* f.setUpWith(`console.log(process.pid); setInterval(() => {}, 1000)`)

    const thread = yield* f.start()
    const { setup } = yield* f.watch(thread.id, (shown) => (shown.setup?.output ?? "") !== "")
    const pid = Number(setup!.output)
    assert.isTrue(isRunning(pid))

    yield* f.client.StopTurn({ threadId: thread.id })

    const stopped = yield* f.watch(
      thread.id,
      ({ turns, setup: shown }) => settled(1)(turns) && shown === null,
    )

    assert.equal(stopped.turns[0]?.ended?.ending._tag, "Stopped")
    assert.isFalse(isRunning(pid))

    yield* f.setUpWith(appending)
    yield* f.send(thread.id, "Say hello again")
    const again = yield* f.watch(thread.id, ({ turns }) => settled(2)(turns))

    assert.equal(again.turns[1]?.ended?.ending._tag, "Done")
    assert.deepInclude(again.setup, { turnId: again.turns[1]!.id, output: "installed" })
  }),
)

const leavingAProgram = `
  import { spawn } from "node:child_process"
  import { dirname } from "node:path"
  const left = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], {
    cwd: dirname(process.execPath),
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
  })
  left.unref()
  console.log(left.pid)
`

it.live("starts the agent though a program the setup command left running holds its output", () =>
  Effect.gen(function* () {
    const f = yield* fixture
    yield* f.setUpWith(leavingAProgram)

    const thread = yield* f.start()
    const { setup } = yield* f.watch(thread.id, (shown) => (shown.setup?.output ?? "") !== "")
    const pid = Number(setup!.output)

    yield* Effect.addFinalizer(() => killProcess(pid).pipe(Effect.orDie))

    const [first] = yield* f.transcript(thread.id, settled(1))
    assert.equal(first?.ended?.ending._tag, "Done")
    assert.isTrue(isRunning(pid))
  }),
)

it.live("never sets up a worktree the agent has already worked in", () =>
  Effect.gen(function* () {
    const f = yield* fixture
    yield* f.setUpWith(appending)
    const lead = yield* f.startLead()

    yield* f.client.SetSetupCommand({ repository, command: null })
    yield* f.send(lead.id, "Say hello")
    yield* f.transcript(lead.id, settled(1))

    yield* f.setUpWith(appending)
    yield* f.send(lead.id, "Say hello again")
    yield* f.transcript(lead.id, settled(2))

    assert.isFalse(existsSync(join(f.worktree(lead.id), "setup.log")))
  }),
)

it.live("keeps a Local checkout's setup command when it is linked again", () =>
  Effect.gen(function* () {
    const f = yield* fixture
    yield* f.client.SetSetupCommand({ repository, command: "pnpm install" })
    const linked = yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

    assert.equal(linked.setupCommand, "pnpm install")
  }),
)
