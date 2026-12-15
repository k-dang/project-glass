import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { Effect, Exit, Scope } from "effect"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { isolatedHome } from "../../test/harness"
import { scratchFolder } from "./scratchFolder"

const opened = (folder: string, scope: Scope.Scope) =>
  scratchFolder(folder, "pi").pipe(Scope.provide(scope), Effect.provide(NodeFileSystem.layer))

const ownedBy = (folder: string, pid: number) => {
  mkdirSync(folder)
  writeFileSync(join(folder, "glass-owner.pid"), String(pid))

  return folder
}

it.live("gives each session its own folder, and closing one leaves the other's", () =>
  Effect.gen(function* () {
    const thread = join(yield* isolatedHome, "thread")
    const first = yield* Scope.make()
    const second = yield* Scope.make()

    const firstFolder = yield* opened(thread, first)
    const secondFolder = yield* opened(thread, second)

    assert.notStrictEqual(firstFolder, secondFolder)

    yield* Scope.close(first, Exit.void)

    assert.isFalse(existsSync(firstFolder))
    assert.isTrue(existsSync(secondFolder))

    yield* Scope.close(second, Exit.void)
  }),
)

it.live("removes the Thread's folders whose process has exited, and keeps the rest", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const exited = spawnSync(process.execPath, ["-e", ""]).pid

    const abandoned = ownedBy(join(home, "thread.pi-abandoned"), exited)
    const live = ownedBy(join(home, "thread.pi-live"), process.ppid)
    const starting = join(home, "thread.pi-starting")
    mkdirSync(starting)
    const otherThread = ownedBy(join(home, "other.pi-abandoned"), exited)
    const scope = yield* Scope.make()

    yield* opened(join(home, "thread"), scope)

    assert.isFalse(existsSync(abandoned))
    assert.isTrue(existsSync(live))
    assert.isTrue(existsSync(starting))
    assert.isTrue(existsSync(otherThread))

    yield* Scope.close(scope, Exit.void)
  }),
)
