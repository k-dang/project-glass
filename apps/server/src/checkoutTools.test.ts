import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { Effect, type Schema } from "effect"
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gitIn } from "../test/gitRepositories"
import { isolatedHome } from "../test/harness"
import { checkoutTools } from "./checkoutTools"

const checkoutWith = Effect.fnUntraced(function* (files: Readonly<Record<string, string>>) {
  const home = yield* isolatedHome
  const checkout = join(home, "checkout")
  mkdirSync(join(checkout, "src"), { recursive: true })
  writeFileSync(join(home, "secret.txt"), "secret")

  for (const [path, text] of Object.entries(files)) writeFileSync(join(checkout, path), text)
  gitIn(checkout, "init", "--quiet")
  gitIn(checkout, "add", ".")

  const tools = yield* checkoutTools(checkout)

  const call = (name: string, input: Schema.Json) =>
    tools.find((tool) => tool.name === name)!.reply(input)

  return { home, checkout, call }
})

const read = (path: string, offset: number | null = null, limit: number | null = null) => ({
  path,
  offset,
  limit,
})

it.live("reads a file of the checkout by numbered lines, saying how many are left", () =>
  Effect.gen(function* () {
    const f = yield* checkoutWith({ "src/a.ts": "one\ntwo\nthree\n" })

    assert.deepStrictEqual(yield* f.call("read_file", read("src/a.ts")), {
      accepted: true,
      text: "1\tone\n2\ttwo\n3\tthree",
    })
    assert.deepStrictEqual(yield* f.call("read_file", read("src/a.ts", 2, 1)), {
      accepted: true,
      text: "2\ttwo\n… (1 more lines)",
    })
    assert.isFalse((yield* f.call("read_file", read("src/a.ts", 9))).accepted)
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.live("cuts a long answer at a whole line, saying what is left", () =>
  Effect.gen(function* () {
    const long = Array.from({ length: 1500 }, () => "x".repeat(80)).join("\n")
    const f = yield* checkoutWith({ "long.txt": long, "one-line.txt": `${"y".repeat(90_000)}\nz` })

    const { text } = yield* f.call("read_file", read("long.txt"))
    const shown = text.split("\n")
    assert.isBelow(text.length, 61_000)
    assert.match(shown.at(-2)!, /^\d+\tx{80}$/)
    assert.equal(shown.at(-1), `… (${1500 - (shown.length - 1)} more lines)`)

    assert.match(
      (yield* f.call("read_file", read("one-line.txt"))).text,
      /^1\ty{59000,}\n… \(line 1 is too long: the rest of it is left out\)\n… \(1 more lines\)$/,
    )

    const found = yield* f.call("search_files", { pattern: "x", glob: "long.txt" })
    assert.match(found.text, /:x{80}\n… \(more matches left out: narrow it down\)$/)
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.live("refuses to read anything outside the checkout, symlinks included", () =>
  Effect.gen(function* () {
    const f = yield* checkoutWith({ "src/a.ts": "one\n" })
    symlinkSync(join(f.home, "secret.txt"), join(f.checkout, "link.txt"))
    symlinkSync(f.home, join(f.checkout, "up"))

    for (const path of [
      "../secret.txt",
      join(f.home, "secret.txt"),
      "link.txt",
      "up/secret.txt",
      "src",
      "missing.ts",
    ]) {
      const { accepted, text } = yield* f.call("read_file", read(path))
      assert.isFalse(accepted, path)
      assert.notInclude(text.replaceAll("secret.txt", ""), "secret")
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.live("searches and lists the checkout's files, and never takes a search for a git option", () =>
  Effect.gen(function* () {
    const f = yield* checkoutWith({
      "src/a.ts": "const greet = 1\n",
      "b.md": "greet\n--no-index\n",
    })

    symlinkSync(f.home, join(f.checkout, "up"))
    gitIn(f.checkout, "add", ".")

    assert.deepStrictEqual(yield* f.call("search_files", { pattern: "gre+t", glob: null }), {
      accepted: true,
      text: "b.md:1:greet\nsrc/a.ts:1:const greet = 1",
    })
    assert.equal(
      (yield* f.call("search_files", { pattern: "greet", glob: "**/*.ts" })).text,
      "src/a.ts:1:const greet = 1",
    )
    assert.equal(
      (yield* f.call("search_files", { pattern: "--no-index", glob: null })).text,
      "b.md:2:--no-index",
    )
    assert.equal(
      (yield* f.call("search_files", { pattern: "nowhere", glob: null })).text,
      "Nothing matches.",
    )
    assert.isFalse((yield* f.call("search_files", { pattern: "(", glob: null })).accepted)
    assert.isFalse((yield* f.call("search_files", { pattern: "secret", glob: "../" })).accepted)
    assert.equal((yield* f.call("list_files", { glob: "src" })).text, "src/a.ts")
    assert.isFalse((yield* f.call("list_files", { glob: "../" })).accepted)
    assert.isFalse((yield* f.call("list_files", {})).accepted)

    for (const glob of [join(f.checkout, "src"), "/src", "Z:src"]) {
      const refusals = [
        yield* f.call("list_files", { glob }),
        yield* f.call("search_files", { pattern: "greet", glob }),
      ]

      for (const { accepted, text } of refusals) {
        assert.isFalse(accepted)
        assert.include(text, "Expected a glob from the checkout root")
      }
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
