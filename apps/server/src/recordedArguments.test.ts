import { Option, Predicate } from "effect"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { assert, expect, it } from "vite-plus/test"
import { decodeJson, isJsonArray, isJsonObject, type Json } from "../test/replay"
import { argumentLimit } from "./agentRunners"

const recordings = join(import.meta.dirname, "..", "test", "recordings")

const argumentsIn = (value: Json): ReadonlyArray<string> =>
  isJsonArray(value)
    ? value.flatMap(argumentsIn)
    : isJsonObject(value)
      ? Object.entries(value).flatMap(([name, inner]) =>
          name === "args" && isJsonArray(inner)
            ? inner.filter(Predicate.isString)
            : argumentsIn(inner),
        )
      : []

it("stays under the argument length endpoint security tools kill processes for", () => {
  const recorded = readdirSync(recordings, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".json"))
    .flatMap((path) => {
      const recording = Option.getOrUndefined(
        decodeJson(readFileSync(join(recordings, path), "utf8")),
      )

      assert.isDefined(recording, `Invalid JSON in ${path}`)

      return argumentsIn(recording)
    })

  expect(recorded.length).toBeGreaterThan(0)
  expect(Math.max(...recorded.map(({ length }) => length))).toBeLessThan(argumentLimit)
})
