import { assert, it } from "@effect/vitest"
import { Effect, Exit } from "effect"
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { borrowLogin } from "./borrowLogin"
import { isolatedHome } from "./harness"

const original = '{"token":"original"}'

const rotated = '{"token":"rotated"}'

const newer = '{"token":"newer"}'

const recording = Effect.gen(function* () {
  const source = yield* isolatedHome
  const destination = join(source, "recording")
  mkdirSync(destination)
  const login = join(source, "auth.json")
  const copy = join(destination, "auth.json")
  writeFileSync(login, original)

  const record = (during: () => void) =>
    borrowLogin(source, destination).pipe(Effect.andThen(Effect.sync(during)), Effect.scoped)

  return { source, login, copy, record }
})

it.live("returns a rotated login only if the provider's file is still the one borrowed", () =>
  Effect.gen(function* () {
    const { login, copy, record } = yield* recording
    yield* record(() => {
      assert.equal(readFileSync(copy, "utf8"), original)
      writeFileSync(copy, rotated)
    })
    assert.equal(readFileSync(login, "utf8"), rotated)

    yield* record(() => writeFileSync(login, newer))
    assert.equal(readFileSync(login, "utf8"), newer)
  }),
)

it.live("reports conflicting refreshes without overwriting or restoring a removed login", () =>
  Effect.gen(function* () {
    const { source, login, copy, record } = yield* recording

    const conflict = yield* Effect.exit(
      record(() => {
        writeFileSync(copy, rotated)
        writeFileSync(login, newer)
      }),
    )

    assert.isTrue(Exit.isFailure(conflict))
    assert.equal(readFileSync(login, "utf8"), newer)

    const removed = yield* Effect.exit(
      record(() => {
        writeFileSync(copy, rotated)
        rmSync(login)
      }),
    )

    assert.isTrue(Exit.isFailure(removed))
    assert.deepStrictEqual(readdirSync(source), ["recording"])
  }),
)

it.live("keeps the original login if the recording stops mid-write", () =>
  Effect.gen(function* () {
    const { login, copy, record } = yield* recording
    const partial = yield* Effect.exit(record(() => writeFileSync(copy, '{"token":')))
    assert.isTrue(Exit.isFailure(partial))
    assert.equal(readFileSync(login, "utf8"), original)
  }),
)
