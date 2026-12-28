import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { tmpdir } from "node:os"
import { Git } from "./git"

const printLocale = ["-c", `alias.locale=!printf %s "$LC_ALL"`, "locale"]

const german = { LC_ALL: "de_DE.UTF-8" }

layer(Git.layer.pipe(Layer.provide(NodeServices.layer)))((it) => {
  it.effect("runs git in English, whatever locale the caller passes", () =>
    Effect.gen(function* () {
      const git = yield* Git

      const locales = {
        run: yield* git.run(tmpdir(), printLocale, german),
        isolated: yield* git.isolated(printLocale, german),
      }

      assert.deepStrictEqual(locales, { run: "C", isolated: "C" })
    }),
  )
})
