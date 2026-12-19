import { Effect } from "effect"
import { execFile } from "node:child_process"

const MARKER = "__GLASS_PATH__"

const TIMEOUT_MS = 5_000

const readInteractiveLoginPath = (shell: string, env: NodeJS.ProcessEnv) =>
  Effect.promise(
    () =>
      new Promise<string | undefined>((resolve) => {
        const child = execFile(
          shell,
          ["-ilc", `printf '${MARKER}%s${MARKER}' "$PATH"`],
          { env, encoding: "utf8", timeout: TIMEOUT_MS },
          (error, stdout) => {
            const [, path, after] = stdout.split(MARKER)
            resolve(error === null && after !== undefined && path ? path : undefined)
          },
        )

        child.stdin?.end()
      }),
  )

const mergePaths = (...paths: ReadonlyArray<string | undefined>) =>
  [...new Set(paths.flatMap((path) => (path ?? "").split(":")).filter(Boolean))].join(":")

export const prependLoginShellPath = (
  env: NodeJS.ProcessEnv,
  shells: ReadonlyArray<string | undefined>,
) =>
  Effect.gen(function* () {
    for (const shell of new Set(shells)) {
      if (!shell) continue

      const path = yield* readInteractiveLoginPath(shell, env)

      if (path) {
        env["PATH"] = mergePaths(path, env["PATH"])

        return
      }
    }
  })
