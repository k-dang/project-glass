import { createHash } from "node:crypto"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { removeFolder } from "../../server/test/glassHome"
import { claudeLoginEnvironment } from "../../server/test/recordClaudeLogin"
import { cases, type Case } from "./cases"
import { judge } from "./judge"
import { type Row, rowsIn, summaryOf, writePage } from "./page"
import { type WrittenTour, wordsOf } from "./tourText"
import { readMaterial, writerInput, writeTour } from "./writeTour"

const USAGE = `Runs the Tour prompt eval.

  pnpm --filter @glass/evals tour --writer oracle|null|mistakes [--case <id>]...
  pnpm --filter @glass/evals tour --variant baseline|v<N> [--case <id>]... [--reps 2]

oracle, null and mistakes replace the agent with a scripted Tour: one that states each fact, one
that says nothing, and one that adds a wrong claim. They check the judge itself, and fail when it
grades one wrong. Naming a variant writes real Tours of merged Glass PRs with the prompt in
apps/server/src/tourPrompt.ts. Both use your Claude Code login and cost money. A variant's finished
Tours are kept, so a second call continues.`

const { values } = parseArgs({
  options: {
    writer: { type: "string" },
    variant: { type: "string" },
    case: { type: "string", multiple: true },
    reps: { type: "string", default: "2" },
  },
})

const scriptedTour = (intent: string): WrittenTour => ({
  intent,
  chapters: [{ title: "The change", explanation: "", files: [] }],
})

interface Script {
  readonly write: (picked: Case) => WrittenTour
  readonly told: boolean
  readonly wrong: boolean
}

const scripted = new Map<string, Script>([
  [
    "oracle",
    {
      write: ({ facts }) => scriptedTour(facts.map(({ fact }) => fact).join(" ")),
      told: true,
      wrong: false,
    },
  ],
  [
    "null",
    {
      write: () => scriptedTour("This pull request changes some code."),
      told: false,
      wrong: false,
    },
  ],
  [
    "mistakes",
    {
      write: ({ facts, mistake }) =>
        scriptedTour([...facts.map(({ fact }) => fact), mistake].join(" ")),
      told: true,
      wrong: true,
    },
  ],
])

const script = scripted.get(values.writer ?? "")

const usable =
  values.writer === undefined
    ? /^(baseline|v\d+)$/.test(values.variant ?? "")
    : script !== undefined && values.variant === undefined

if (!usable) {
  console.log(USAGE)
  process.exit(1)
}

for (const id of values.case ?? [])
  if (!cases.some((known) => known.id === id)) throw new Error(`No case ${id}`)

const AT_ONCE = 5

const flow =
  script === undefined
    ? fileURLToPath(new URL("../results/tour", import.meta.url))
    : mkdtempSync(join(tmpdir(), "tour-eval-"))

const folder = join(flow, values.writer ?? values.variant ?? "")

const evalHash = createHash("sha256")
  .update(
    ["cases.ts", "judge.ts", "tourText.ts"]
      .map((name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8"))
      .join("\n"),
  )
  .digest("hex")

const measured = join(folder, "prompt.txt")

if (existsSync(measured) && readFileSync(measured, "utf8") !== writerInput)
  throw new Error("This variant was measured on another prompt or model. Use a new v<N>.")

if (rowsIn(folder).some(({ eval_hash }) => eval_hash !== evalHash))
  throw new Error(
    `The cases or judge changed. Delete ${join(folder, "results.jsonl")} to judge the saved Tours again.`,
  )

mkdirSync(join(folder, "tours"), { recursive: true })

writeFileSync(measured, writerInput)

const home = realpathSync.native(mkdtempSync(join(tmpdir(), "tour-eval-home-")))

Object.assign(process.env, claudeLoginEnvironment(home), { ANTHROPIC_MODEL: "" })

const materials = new Map<string, Promise<string>>()

const materialOf = (picked: Case) => {
  const material = materials.get(picked.id) ?? readMaterial(picked, home)
  materials.set(picked.id, material)

  return material
}

const written = async (
  picked: Case,
  name: string,
): Promise<Awaited<ReturnType<typeof writeTour>>> => {
  if (script !== undefined) return { tour: script.write(picked), cost: 0 }

  const revision = `${picked.base.slice(0, 8)}-${picked.head.slice(0, 8)}`
  const file = join(folder, "tours", `${name}_${revision}.json`)

  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"))

  const attempt = await writeTour(picked, home, mkdtempSync(join(home, "attempt-")))
  writeFileSync(file, JSON.stringify(attempt, null, 2))

  return attempt
}

let errored = 0

let misjudged = 0

const attempt = async (picked: Case, rep: number) => {
  const name = `${picked.id}_rep${rep}`

  try {
    const material = await materialOf(picked)
    const { tour, cost } = await written(picked, name)
    const judged = await judge(picked, tour, material)

    const row: Row = {
      prompt_id: picked.id,
      rep,
      tour,
      facts: judged.facts,
      wrong_claims: judged.wrongClaims,
      cost_usd: cost,
      judge_cost_usd: judged.cost,
      eval_hash: evalHash,
    }

    appendFileSync(join(folder, "results.jsonl"), `${JSON.stringify(row)}\n`)

    const missing = judged.facts.filter(({ told }) => !told).map(({ id }) => id)
    console.log(
      `${name}: ${wordsOf(tour).prose} words, missing [${missing.join(", ")}], ${judged.wrongClaims.length} wrong claims, $${cost.toFixed(2)} + $${judged.cost.toFixed(2)} judge`,
    )

    if (
      script !== undefined &&
      (judged.facts.some(({ told }) => told !== script.told) ||
        judged.wrongClaims.length > 0 !== script.wrong)
    ) {
      misjudged += 1
      console.log(`MISJUDGED ${name}`)
    }
  } catch (error) {
    errored += 1
    appendFileSync(
      join(folder, "errors.jsonl"),
      `${JSON.stringify({ prompt_id: picked.id, rep, error: String(error) })}\n`,
    )
    console.log(`ERROR ${name} ${String(error).slice(0, 1500)}`)
  }
}

const finished = new Set(rowsIn(folder).map(({ prompt_id, rep }) => `${prompt_id}#${rep}`))

const waiting = Array.from({ length: script === undefined ? Number(values.reps) : 1 }, (_, rep) =>
  cases
    .filter(({ id }) => values.case === undefined || values.case.includes(id))
    .map((picked) => ({ picked, rep })),
)
  .flat()
  .filter(({ picked, rep }) => !finished.has(`${picked.id}#${rep}`))

await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift())
      await attempt(next.picked, next.rep)
  }),
)

try {
  await removeFolder(home)
} catch (error) {
  console.warn(`Couldn't remove ${home}: ${String(error)}`)
}

const rows = rowsIn(folder)

if (rows.length > 0) console.log(summaryOf(rows))

console.log(`${errored} errored, ${misjudged} misjudged. ${writePage(flow)}`)

process.exit(errored + misjudged === 0 ? 0 : 1)
