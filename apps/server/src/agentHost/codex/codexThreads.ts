import { Effect, type FileSystem, Predicate } from "effect"
import { join } from "node:path"
import { writeDataFile } from "../../dataFiles"
import { WriteLock } from "../../writeLock"
import { nothingToCopy, type SessionCopy } from "../adapter"
import { failure, HostThreadError } from "../protocol"
import { pathInside } from "../sentSkills"
import type { CodexAppServer } from "./appServer"
import type { ThreadStartParams } from "./protocol"
import { warn } from "../../diagnosticLog"

const mappings = WriteLock.keyed("CodexThreads.mapping")

const forked = Effect.fnUntraced(function* (
  server: CodexAppServer,
  opening: ThreadStartParams,
  threadId: string,
  { turnStart, instructions }: SessionCopy,
) {
  const running = yield* turnStart
  const lately = { threadId, limit: 2 }

  const [last, before] =
    running === null ? [] : (yield* server.request("thread/turns/list", lately)).data

  const started = running !== null && last?.id === running

  if (started && before === undefined) return yield* nothingToCopy

  const opened = yield* server.request("thread/fork", {
    ...opening,
    threadId,
    excludeTurns: true,
    ...(started && before !== undefined && { lastTurnId: before.id }),
  })

  // WARNING: A fork keeps the original's developer instructions and ignores new ones, so its own go in as an item.
  yield* server.request("thread/inject_items", {
    threadId: opened.thread.id,
    items: [
      {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: instructions }],
      },
    ],
  })

  return opened
})

const resumeOrStart = (
  server: CodexAppServer,
  opening: ThreadStartParams,
  saved: string | null,
  copied: { readonly from: string; readonly copy: SessionCopy } | null,
) => {
  const fresh =
    copied === null
      ? server.request("thread/start", opening)
      : forked(server, opening, copied.from, copied.copy)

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

const savedId = (fs: FileSystem.FileSystem, file: string) =>
  fs.readFileString(file).pipe(
    Effect.map((id) => id.trim() || null),
    Effect.catchTag("PlatformError", (error) =>
      Predicate.isTagged(error.reason, "NotFound") ? Effect.succeed(null) : Effect.fail(error),
    ),
    failure("Glass couldn't look up this Thread's Codex thread. Try again."),
  )

export const openCodexThread = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  server: CodexAppServer,
  codexHome: string,
  thread: string,
  opening: ThreadStartParams,
  copy: SessionCopy | undefined,
) {
  const threads = join(codexHome, "glass", "threads")
  const file = pathInside(threads, thread)
  const original = copy === undefined ? null : pathInside(threads, copy.thread)

  if (file === null)
    return yield* new HostThreadError({ message: "Glass couldn't open this Thread on Codex." })

  return yield* mappings.step(file, {
    check: Effect.gen(function* () {
      const saved = yield* savedId(fs, file)
      const from = original === null ? null : yield* savedId(fs, original)

      if (copy !== undefined && saved === null && from === null) return yield* nothingToCopy

      const opened = yield* resumeOrStart(
        server,
        opening,
        saved,
        copy === undefined || from === null ? null : { from, copy },
      ).pipe(
        Effect.catch((error) =>
          error === nothingToCopy
            ? Effect.fail(nothingToCopy)
            : Effect.fail(error).pipe(failure("Codex couldn't open this Thread. Try again.")),
        ),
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
