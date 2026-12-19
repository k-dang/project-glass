import { Console, Effect } from "effect"
import { Flag, GlobalFlag } from "effect/cli"
import { stripVTControlCharacters } from "node:util"

export const json = GlobalFlag.Setting("json")({
  flag: Flag.Boolean("json").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Print JSON for scripts."),
  ),
})

export const plain = (text: string) =>
  stripVTControlCharacters(text).replace(/[\p{Cc}]/gu, (char) =>
    char === "\n" || char === "\t" ? char : "",
  )

export const print = <A>(value: A, render: (value: A) => string) =>
  Effect.flatMap(json, (asJson) =>
    Console.log(asJson ? JSON.stringify(value) : plain(render(value))),
  )

export const rows = (lines: ReadonlyArray<string>, empty: string) =>
  lines.length === 0 ? empty : lines.join("\n")
