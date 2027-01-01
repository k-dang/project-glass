import {
  type FileEntry,
  parseSessionEntries,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent"
import { Array as Arr, Effect, FileSystem } from "effect"
import { warn } from "../diagnosticLog"
import { nothingToCopy, readBesideRunningTurn, type SessionCopy } from "./adapter"
import { HostThreadError } from "./protocol"

const entriesBefore = (entries: ReadonlyArray<FileEntry>, mark: string) =>
  Arr.takeWhile(entries, ({ type, timestamp }) => type === "session" || timestamp < mark)

const sessionsIn = (folder: string) =>
  process.env["PI_CODING_AGENT_SESSION_DIR"] ?? SettingsManager.create(folder).getSessionDir()

export const hasSession = (folder: string, thread: string) =>
  Effect.sync(() => SessionManager.findById(folder, thread, sessionsIn(folder)) !== undefined)

export const copyFlags = Effect.fnUntraced(
  function* (folder: string, thread: string, copy: SessionCopy) {
    const fs = yield* FileSystem.FileSystem

    const original = SessionManager.findById(folder, copy.thread, sessionsIn(folder))

    if (original === undefined) return yield* nothingToCopy

    const { saved, mark } = yield* readBesideRunningTurn(copy, fs.readFileString(original))
    const entries = parseSessionEntries(saved)
    const finished = mark === null ? entries : entriesBefore(entries, mark)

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
