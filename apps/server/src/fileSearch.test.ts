import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { cachedFileSearch } from "./fileSearch"

it.effect(
  "shares a listing across queries, ranking filenames before folders within six results",
  () =>
    Effect.gen(function* () {
      const listed: Array<string> = []

      const search = yield* cachedFileSearch(({ branch }: { branch: string }) =>
        Effect.sync(() => {
          listed.push(branch)

          return [
            `${branch}/Fix/readme`,
            "fixtures/a",
            "fixtures/b",
            "fixtures/c",
            "fixtures/d",
            "fixtures/e",
            "src/FIX.ts",
            "test/fix.ts",
          ]
        }),
      )

      const [files, exact] = yield* Effect.all(
        [search({ branch: "main" }, "FiX"), search({ branch: "main" }, "fix.ts")],
        { concurrency: "unbounded" },
      )

      assert.deepStrictEqual(files, [
        "src/FIX.ts",
        "test/fix.ts",
        "main/Fix/readme",
        "fixtures/a",
        "fixtures/b",
        "fixtures/c",
      ])
      assert.deepStrictEqual(exact, ["src/FIX.ts", "test/fix.ts"])
      assert.deepStrictEqual(yield* search({ branch: "other" }, "readme"), ["other/Fix/readme"])
      assert.deepStrictEqual(listed, ["main", "other"])
    }),
)

it.effect("shares a failed listing while typing and retries after the failure expires", () =>
  Effect.gen(function* () {
    let attempts = 0

    const search = yield* cachedFileSearch((_folder: string) =>
      Effect.suspend(() =>
        ++attempts === 1 ? Effect.fail("offline") : Effect.succeed(["file.ts"]),
      ),
    )

    assert.equal(yield* Effect.flip(search("repo", "f")), "offline")
    assert.equal(yield* Effect.flip(search("repo", "fi")), "offline")
    yield* TestClock.adjust("6 seconds")
    assert.deepStrictEqual(yield* search("repo", "file"), ["file.ts"])
  }),
)
