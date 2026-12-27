import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent"
import { Effect, FileSystem, Option, Schema } from "effect"
import { warn } from "../diagnosticLog"
import { nothingToCopy, type SessionCopy } from "./adapter"
import { HostThreadError } from "./protocol"

const decodeEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.String, timestamp: Schema.String })),
)

const entriesBefore = (session: string, turnStart: string) => {
  const lines = session.split("\n")

  const first = lines.findIndex((line) =>
    Option.exists(
      decodeEntry(line),
      ({ type, timestamp }) => type !== "session" && timestamp >= turnStart,
    ),
  )

  return first === -1 ? lines : lines.slice(0, first)
}

const hasMessages = (lines: ReadonlyArray<string>) =>
  lines.some((line) => Option.exists(decodeEntry(line), ({ type }) => type === "message"))

export const copyFlags = Effect.fnUntraced(
  function* (folder: string, thread: string, copy: SessionCopy) {
    const fs = yield* FileSystem.FileSystem

    const sessions =
      process.env["PI_CODING_AGENT_SESSION_DIR"] ?? SettingsManager.create(folder).getSessionDir()

    if (SessionManager.findById(folder, thread, sessions) !== undefined) return []

    const original = SessionManager.findById(folder, copy.thread, sessions)

    if (original === undefined) return yield* nothingToCopy

    const turnStart = yield* copy.turnStart

    if (turnStart === null) return ["--fork", original]

    const finished = entriesBefore(yield* fs.readFileString(original), turnStart)

    if (!hasMessages(finished)) return yield* nothingToCopy

    const file = yield* fs.makeTempFileScoped({ prefix: "glass-pi-copy-", suffix: ".jsonl" })
    yield* fs.writeFileString(file, `${finished.join("\n")}\n`)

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
