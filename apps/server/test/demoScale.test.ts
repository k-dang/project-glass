import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { parseFakeScale } from "./demoScale"

it.effect("reads each scale key and gives each seeded Thread one Turn unless told otherwise", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual(yield* parseFakeScale("threads=500, turns=40,busy=3"), {
      threads: 500,
      turns: 40,
      prs: 0,
      busy: 3,
    })
    assert.deepStrictEqual(yield* parseFakeScale("prs=200"), {
      threads: 0,
      turns: 1,
      prs: 200,
      busy: 0,
    })
  }),
)

const refusal = (spec: string) =>
  parseFakeScale(spec).pipe(
    Effect.flip,
    Effect.map(({ message }) => message),
  )

it.effect("refuses a spec it can't read, saying what is wrong", () =>
  Effect.gen(function* () {
    assert.strictEqual(
      yield* refusal("threads=5,users=2"),
      'GLASS_FAKE_SCALE has an unknown key "users". Use threads, turns, prs, busy, as in threads=500,turns=40,busy=3.',
    )
    assert.strictEqual(
      yield* refusal("threads=lots"),
      'GLASS_FAKE_SCALE needs a whole number for threads, as in threads=3; it got "threads=lots".',
    )
    assert.strictEqual(
      yield* refusal("busy"),
      'GLASS_FAKE_SCALE needs a whole number for busy, as in busy=3; it got "busy".',
    )
    assert.strictEqual(yield* refusal("prs=1,prs=2"), "GLASS_FAKE_SCALE gives prs twice.")
  }),
)
