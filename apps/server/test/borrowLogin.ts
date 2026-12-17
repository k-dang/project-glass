import { Effect, Option } from "effect"
import { randomUUID } from "node:crypto"
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { lockSync } from "proper-lockfile"
import { decodeJson, isJsonObject } from "./replay"

const PI_AUTH_LOCK_STALE_MS = 30_000

const withLogin = <A>(path: string, use: (contents: Buffer) => A) => {
  const unlock = lockSync(path, { stale: PI_AUTH_LOCK_STALE_MS })

  try {
    return use(readFileSync(path))
  } finally {
    unlock()
  }
}

const publishRefresh = (login: string, original: Buffer, refreshed: Buffer) => {
  if (refreshed.equals(original)) return

  if (!Option.exists(decodeJson(refreshed.toString()), isJsonObject))
    throw new Error("The recorder returned an incomplete login. Kept the original login.")

  const staged = `${login}.${randomUUID()}.tmp`

  try {
    writeFileSync(staged, refreshed, { mode: 0o600, flag: "wx" })

    withLogin(login, (current) => {
      if (current.equals(refreshed)) return

      if (!current.equals(original))
        throw new Error("Login changed during recording. Kept the newer login.")

      renameSync(staged, login)
    })
  } finally {
    rmSync(staged, { force: true })
  }
}

export const borrowLogin = Effect.fnUntraced(function* (source: string, destination: string) {
  const login = realpathSync(join(source, "auth.json"))
  const copy = join(destination, "auth.json")
  const original = withLogin(login, (contents) => contents)
  writeFileSync(copy, original, { mode: 0o600 })

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => publishRefresh(login, original, readFileSync(copy))),
  )
})
