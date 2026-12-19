import { Effect } from "effect"
import { execFile } from "node:child_process"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { assert, describe, it } from "@effect/vitest"
import { prependLoginShellPath } from "./loginShellPath"

const tempDirectory = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "glass-login-shell-"))),
  (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
)

const executable = (directory: string, name: string, script: string) =>
  Effect.promise(async () => {
    const path = join(directory, name)
    await writeFile(path, `#!/bin/sh\n${script}\n`)
    await chmod(path, 0o755)

    return path
  })

const fakeShell = (directory: string, name: string, profile: string) =>
  executable(directory, name, `[ "$1" = -ilc ] || exit 1\n${profile}\neval "$2"`)

describe("login shell PATH", () => {
  it.live.skipIf(process.platform === "win32")(
    "finds an interactive login tool with only the system directories on PATH",
    () =>
      Effect.gen(function* () {
        const directory = yield* tempDirectory

        const tool = "glass-agent"
        yield* executable(directory, tool, "echo ready")

        const shell = yield* fakeShell(
          directory,
          "zsh",
          'echo "Welcome back"\nPATH="${0%/*}:$PATH:/usr/bin"; export PATH',
        )

        const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin" }

        yield* prependLoginShellPath(env, [shell])

        assert.strictEqual(env["PATH"], `${directory}:/usr/bin:/bin`)
        const result = yield* Effect.promise(() => promisify(execFile)(tool, [], { env }))
        assert.strictEqual(result.stdout.trim(), "ready")
      }),
  )

  it.live.skipIf(process.platform === "win32")(
    "falls through missing, failed or incomplete shells",
    () =>
      Effect.gen(function* () {
        const directory = yield* tempDirectory
        const failed = yield* fakeShell(directory, "failed", 'eval "$2"; exit 1')

        const truncated = yield* fakeShell(
          directory,
          "truncated",
          'printf "__GLASS_PATH__/bad"; exit 0',
        )

        const bash = yield* fakeShell(directory, "bash", "PATH=/opt/homebrew/bin; export PATH")

        const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" }

        yield* prependLoginShellPath(env, [
          undefined,
          join(directory, "missing"),
          failed,
          truncated,
          bash,
        ])

        assert.strictEqual(env["PATH"], "/opt/homebrew/bin:/usr/bin")
      }),
  )
})
