import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk"
import { Effect } from "effect"
import { execFile, spawn } from "node:child_process"

const EXIT_GRACE = "2 seconds"

const start = ({ command, args, cwd, env, signal }: SpawnOptions) =>
  spawn(command, args, { cwd, env, signal, stdio: "pipe", windowsHide: true })

export const claudeProcess = (onStderr: (text: string) => void) => {
  let child: ReturnType<typeof start> | undefined

  const exited = Effect.callback<void>((resume) => {
    if (child?.pid === undefined || child.exitCode !== null || child.signalCode !== null)
      resume(Effect.void)
    else child.once("exit", () => resume(Effect.void))
  }).pipe(Effect.interruptible)

  const killWithCommands = Effect.callback<void>((resume) => {
    execFile("taskkill", ["/pid", String(child?.pid), "/T", "/F"], { windowsHide: true }, () =>
      resume(Effect.void),
    )
  })

  return {
    spawn: (options: SpawnOptions) => {
      child = start(options)
      child.stderr
        .setEncoding("utf8")
        .on("data", onStderr)
        .on("error", (error) => onStderr(String(error)))

      return child
    },
    exitedAfterClose:
      process.platform === "win32"
        ? exited.pipe(
            Effect.timeoutOrElse({
              duration: EXIT_GRACE,
              orElse: () => killWithCommands.pipe(Effect.andThen(exited)),
            }),
          )
        : exited,
  }
}
