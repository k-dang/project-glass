import { execSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { Effect } from "effect"
import { leadInstructions } from "../../src/agentHost/leadInstructions"
import { attempt } from "./attempt.ts"
import { cases } from "./cases.ts"

const USAGE = `Plays each case with a real Lead on scripted Threads and a fake GitHub, then grades what it did.

  pnpm --filter @glass/server eval:lead [--cases <id,id>] [--reps <n>] [--scripted]

The Lead runs on Opus 5.5 and the judge on Fable 5.2, with your own Claude Code login. One pass over
every case costs about $7 at list price, plus judging. --scripted plays a correct answer to each case
instead and skips the judge, which checks the eval itself without calling a model.

Plays are kept in evals/lead/results/<hash of the Lead's instructions>, so running it again only
grades them again and plays what is missing. After a change to a case's setup or to anything else the
Lead reads, delete that folder first.`

const { values } = parseArgs({
  options: {
    cases: { type: "string" },
    reps: { type: "string", default: "1" },
    scripted: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
})

if (values.help) {
  console.log(USAGE)
  process.exit(0)
}

const { scripted } = values

const ids = values.cases?.split(",") ?? cases.map(({ id }) => id)

const unknown = ids.find((id) => !cases.some((known) => known.id === id))

if (unknown !== undefined) throw new Error(`There is no case ${unknown}`)

const promptHash = createHash("sha256").update(leadInstructions).digest("hex").slice(0, 8)

const folder = fileURLToPath(
  new URL(join("results", scripted ? "scripted" : promptHash), import.meta.url),
)

mkdirSync(folder, { recursive: true })

execSync(
  "pnpm exec vp pack evals/lead/evalAgentHost.ts --no-config --format esm --platform node --target node24 --no-clean -d dist-eval",
  { cwd: fileURLToPath(new URL("../..", import.meta.url)), stdio: ["ignore", "ignore", "inherit"] },
)

const planned = Array.from({ length: Number(values.reps) }, (_, rep) =>
  cases.filter(({ id }) => ids.includes(id)).map((found) => ({ found, rep: rep + 1 })),
).flat()

const [plays, broken] = await Effect.runPromise(
  Effect.partition(
    planned,
    ({ found, rep }) =>
      Effect.tryPromise({
        try: () => attempt(found, join(folder, `${found.id}_${rep}.json`), scripted),
        catch: (cause) => ({ play: `${found.id} ${rep}`, cause }),
      }).pipe(
        Effect.map(({ checks, ...measured }) => {
          const missed = checks.filter(({ holds }) => !holds)
          const passed = missed.length === 0

          console.log(
            [
              `${passed ? "✓" : "✗"} ${found.id} ${rep}`,
              ...missed.map((check) => `    ${check.name}${check.why}`),
            ].join("\n"),
          )

          return { ...measured, passed, mustHold: found.mustHold }
        }),
      ),
    { concurrency: 4 },
  ),
)

for (const { play, cause } of broken) console.error(`! ${play} didn't finish:`, cause)

const share = (some: typeof plays) => `${some.filter(({ passed }) => passed).length}/${some.length}`

const total = (key: "costUsd" | "replyWords" | "toolCalls") =>
  plays.reduce((sum, one) => sum + one[key], 0)

console.log(`
Passed: ${share(plays)}, must hold: ${share(plays.filter(({ mustHold }) => mustHold))}
Tool calls: ${total("toolCalls")}, words of reply: ${total("replyWords")}
Cost: $${total("costUsd").toFixed(2)} at list price, without the judge
Saved in ${folder}`)

if (plays.length === 0 || broken.length > 0 || plays.some(({ passed }) => !passed))
  process.exitCode = 1
