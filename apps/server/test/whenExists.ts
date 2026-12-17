import { Effect } from "effect"
import { existsSync } from "node:fs"
import { eventually } from "./eventually.ts"

export const whenExists = (path: string, signal?: AbortSignal) =>
  Effect.runPromise(
    eventually(Effect.suspend(() => (existsSync(path) ? Effect.void : Effect.fail(path)))),
    { signal },
  )
