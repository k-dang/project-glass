import { Effect, type FileSystem, Predicate } from "effect"
import { join } from "node:path"
import { writeDataFile } from "../../dataFiles"
import { WriteLock } from "../../writeLock"
import { nothingToCopy, type SessionCopy } from "../adapter"
import { failure, HostThreadError } from "../protocol"
import { pathInside } from "../sentSkills"
import type { CodexAppServer } from "./appServer"
import type { DynamicTool, ThreadSettings } from "./protocol"
import { warn } from "../../diagnosticLog"

const mappings = WriteLock.keyed("CodexThreads.mapping")

export const couldntOpen = failure("Codex couldn't open this Thread. Try again.")

const savedId = (fs: FileSystem.FileSystem, file: string) =>
  fs.readFileString(file).pipe(
    Effect.map((id) => id.trim() || null),
    Effect.catchTag("PlatformError", (error) =>
      Predicate.isTagged(error.reason, "NotFound") ? Effect.succeed(null) : Effect.fail(error),
    ),
    failure("Glass couldn't look up this Thread's Codex thread. Try again."),
  )

const forked = Effect.fnUntraced(function* (
  server: CodexAppServer,
  opening: ThreadSettings,
  threadId: string,
  { runningTurnMark, instructions }: SessionCopy,
) {
  const { data: latest } = yield* server
    .request("thread/turns/list", { threadId, limit: 2 })
    .pipe(couldntOpen)

  // WARNING: Read the mark after the list, or a Turn that starts in between is copied as if it had finished.
  const running = yield* runningTurnMark
  const finished = latest.find(({ id }) => id !== running)

  if (finished === undefined) return yield* nothingToCopy

  const opened = yield* server
    .request("thread/fork", {
      ...opening,
      threadId,
      excludeTurns: true,
      lastTurnId: finished.id,
    })
    .pipe(couldntOpen)

  // WARNING: A fork keeps the original's developer instructions and ignores new ones, so its own go in as an item.
  yield* server
    .request("thread/inject_items", {
      threadId: opened.thread.id,
      items: [
        {
          type: "message",
          role: "developer",
          content: [{ type: "input_text", text: instructions }],
        },
      ],
    })
    .pipe(couldntOpen)

  return opened
})

const resumed = (server: CodexAppServer, opening: ThreadSettings, saved: string) => {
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
        return warn("The saved Codex thread is missing", error).pipe(Effect.as(null))

      return Effect.fail(error)
    }),
    couldntOpen,
  )
}

export const openCodexThread = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  server: CodexAppServer,
  codexHome: string,
  thread: string,
  opening: ThreadSettings,
  dynamicTools: ReadonlyArray<DynamicTool>,
  copy: SessionCopy | undefined,
) {
  const threads = join(codexHome, "glass", "threads")
  const file = pathInside(threads, thread)

  if (file === null)
    return yield* new HostThreadError({ message: "Glass couldn't open this Thread on Codex." })

  const copied = Effect.fnUntraced(function* (from: SessionCopy) {
    const original = pathInside(threads, from.thread)
    const originalId = original === null ? null : yield* savedId(fs, original)

    return originalId === null
      ? yield* nothingToCopy
      : yield* forked(server, opening, originalId, from)
  })

  return yield* mappings.step(file, {
    check: Effect.gen(function* () {
      const saved = yield* savedId(fs, file)

      const opened =
        (saved === null ? null : yield* resumed(server, opening, saved)) ??
        (yield* copy === undefined
          ? server
              .request(
                "thread/start",
                dynamicTools.length === 0 ? opening : { ...opening, dynamicTools },
              )
              .pipe(couldntOpen)
          : copied(copy))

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
