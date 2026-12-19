import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { Effect } from "effect"
import { missedWhenScripted, packHost, server, wanted } from "./attempt.ts"

const folder = join(server, "dist-eval", "scripted")

mkdirSync(folder, { recursive: true })

packHost()

const played = await Effect.runPromise(
  Effect.forEach(
    wanted(process.argv[2]),
    ({ id, found }) =>
      Effect.tryPromise(() => missedWhenScripted(found, join(folder, `${id}.json`))).pipe(
        Effect.map((missed) => missed.map(({ name }) => name)),
        Effect.catch(({ cause }) => Effect.succeed([`didn't finish: ${String(cause)}`])),
        Effect.tap((missed) =>
          Effect.sync(() =>
            console.log([`${missed.length === 0 ? "✓" : "✗"} ${id}`, ...missed].join("\n    ")),
          ),
        ),
      ),
    { concurrency: 4 },
  ),
)

const passed = played.filter((missed) => missed.length === 0).length

console.log(`\n${passed} of ${played.length} cases pass with their scripted answer.`)

if (passed < played.length) process.exitCode = 1
