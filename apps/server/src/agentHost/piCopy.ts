import {
  type FileEntry,
  parseSessionEntries,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent"
import { Array as Arr, Effect, FileSystem } from "effect"
import { warn } from "../diagnosticLog"
import { nothingToCopy, type SessionCopy } from "./adapter"
import { HostThreadError } from "./protocol"

const entriesBefore = (entries: ReadonlyArray<FileEntry>, runningTurnMark: string) =>
  Arr.takeWhile(entries, ({ type, timestamp }) => type === "session" || timestamp < runningTurnMark)

export const copyFlags = Effect.fnUntraced(
  function* (folder: string, thread: string, copy: SessionCopy) {
    const fs = yield* FileSystem.FileSystem

    const sessions =
      process.env["PI_CODING_AGENT_SESSION_DIR"] ?? SettingsManager.create(folder).getSessionDir()

    if (SessionManager.findById(folder, thread, sessions) !== undefined) return []

    const original = SessionManager.findById(folder, copy.thread, sessions)

    if (original === undefined) return yield* nothingToCopy

    const entries = parseSessionEntries(yield* fs.readFileString(original))

    // WARNING: Read the mark after the entries, or a Turn that starts in between is copied as if it had finished.
    const runningTurnMark = yield* copy.runningTurnMark
    const finished = runningTurnMark === null ? entries : entriesBefore(entries, runningTurnMark)

    if (!finished.some(({ type }) => type === "message")) return yield* nothingToCopy

    const file = yield* fs.makeTempFileScoped({ prefix: "glass-pi-copy-", suffix: ".jsonl" })
    yield* fs.writeFileString(file, finished.map((entry) => `${JSON.stringify(entry)}\n`).join(""))

    return ["--fork", file]
  },
  Effect.catchTag("PlatformError", (error) =>
    warn("Couldn't copy a pi session", error).pipe(
      Effect.andThen(
        Effect.fail(
          new HostThreadError({ message: "Couldn't copy the Thread's pi session. Try again." }),
        ),
      ),
    ),
  ),
)
