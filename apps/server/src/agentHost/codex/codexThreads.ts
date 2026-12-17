import { Effect, type FileSystem, Predicate } from "effect"
import { join } from "node:path"
import { writeDataFile } from "../../dataFiles"
import { WriteLock } from "../../writeLock"
import { failure, HostThreadError } from "../protocol"
import { pathInside } from "../sentSkills"
import type { CodexAppServer } from "./appServer"
import type { ThreadStartParams } from "./protocol"
import { warn } from "../../diagnosticLog"

const mappings = WriteLock.keyed("CodexThreads.mapping")

const resumeOrStart = (
  server: CodexAppServer,
  opening: ThreadStartParams,
  saved: string | null,
) => {
  const fresh = server.request("thread/start", opening)

  if (saved === null) return fresh

  const resume = server
    .request("thread/resume", {
      ...opening,
      threadId: saved,
      excludeTurns: true,
    })
    .pipe(
      Effect.flatMap((opened) =>
        opened.thread.id === saved
          ? Effect.succeed(opened)
          : Effect.fail(new HostThreadError({ message: "Codex resumed another Thread." })),
      ),
    )

  return resume.pipe(
    Effect.catchTag("CodexRequestFailed", (error) => {
      if (error.code !== -32600) return Effect.fail(error)

      if (error.message.startsWith(`session ${saved} is archived.`))
        return server.request("thread/unarchive", { threadId: saved }).pipe(Effect.andThen(resume))

      if (error.message === `no rollout found for thread id ${saved}`)
        return warn("The saved Codex thread is missing", error).pipe(Effect.andThen(fresh))

      return Effect.fail(error)
    }),
  )
}

export const openCodexThread = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  server: CodexAppServer,
  codexHome: string,
  thread: string,
  opening: ThreadStartParams,
) {
  const file = pathInside(join(codexHome, "glass", "threads"), thread)

  if (file === null)
    return yield* new HostThreadError({ message: "Glass couldn't open this Thread on Codex." })

  return yield* mappings.step(file, {
    check: Effect.gen(function* () {
      const saved = yield* fs.readFileString(file).pipe(
        Effect.map((id) => id.trim() || null),
        Effect.catchTag("PlatformError", (error) =>
          Predicate.isTagged(error.reason, "NotFound") ? Effect.succeed(null) : Effect.fail(error),
        ),
        failure("Glass couldn't look up this Thread's Codex thread. Try again."),
      )

      const opened = yield* resumeOrStart(server, opening, saved).pipe(
        failure("Codex couldn't open this Thread. Try again."),
      )

      return { saved, id: opened.thread.id }
    }),
    save: ({ saved, id }) =>
      id === saved
        ? Effect.void
        : writeDataFile(fs, file, id).pipe(
            failure("Glass couldn't save the Codex thread ID. Try again."),
          ),
    apply: ({ id }) => Effect.succeed(id),
  })
})
