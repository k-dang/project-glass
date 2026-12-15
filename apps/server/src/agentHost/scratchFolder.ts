import { Effect, FileSystem, Predicate } from "effect"
import { randomUUID } from "node:crypto"
import { basename, dirname, join } from "node:path"

const OWNER = "glass-owner.pid"

const stillRunning = (pid: number) => {
  try {
    process.kill(pid, 0)

    return true
  } catch (error) {
    return !(Predicate.hasProperty(error, "code") && error.code === "ESRCH")
  }
}

const removeAbandoned = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const parent = dirname(prefix)
    const names = yield* fs.readDirectory(parent)

    yield* Effect.forEach(
      names.filter((name) => name.startsWith(basename(prefix))),
      (name) =>
        fs.readFileString(join(parent, name, OWNER)).pipe(
          Effect.map(Number),
          Effect.flatMap((pid) =>
            Number.isInteger(pid) && pid > 0 && !stillRunning(pid)
              ? fs.remove(join(parent, name), { recursive: true, force: true })
              : Effect.void,
          ),
          Effect.ignore,
        ),
      { concurrency: "unbounded", discard: true },
    )
  }).pipe(Effect.ignore({ log: "Warn", message: "Couldn't look for abandoned scratch folders" }))

export const scratchFolder = (folder: string, kind: "pi" | "skills") =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const prefix = `${folder}.${kind}-`
    const scratch = `${prefix}${randomUUID()}`

    yield* Effect.acquireRelease(fs.makeDirectory(scratch, { recursive: true }), () =>
      fs.remove(scratch, { recursive: true, force: true }).pipe(Effect.ignore),
    )

    yield* fs.writeFileString(join(scratch, OWNER), String(process.pid))
    yield* removeAbandoned(prefix)

    return scratch
  })
