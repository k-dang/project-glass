import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import type { Check, Evidence } from "./evidence"
import { recordOf } from "./judge"

interface Row {
  readonly prompt_id: string
  readonly rep: number
  readonly grade: { readonly pass: number }
  readonly filing?: {
    readonly expected: "none" | "new"
    readonly over: boolean
    readonly missed: boolean
  }
  readonly checks: ReadonlyArray<Check>
  readonly model: string
  readonly cost_usd?: number
  readonly latency_s: number
  readonly tool_calls: number
  readonly reply_words: number
  readonly prompt_words: number
  readonly eval_hash: string
}

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;")

const style = `body{font:15px/1.5 system-ui;max-width:900px;margin:32px auto;padding:0 20px;color:#1c1c1c;background:#fff}
h2{margin:36px 0 4px;font-size:19px}table{border-collapse:collapse;width:100%}td{border-top:1px solid #ddd;padding:6px 10px 6px 0;vertical-align:top}
.pass{color:#17663a}.fail{color:#b3261e;font-weight:600}.muted{color:#666}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f5f5;padding:14px;font-size:13px}
@media(prefers-color-scheme:dark){body{background:#161616;color:#e6e6e6}pre{background:#222}td{border-color:#333}.pass{color:#6fcf97}.fail{color:#ff8a80}.muted{color:#999}}`

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${title}</title><style>${style}</style>
<h1>${title}</h1>
${body}</html>`

const tallied = (rows: ReadonlyArray<Row>) => {
  const tally = new Map<string, { passed: number; runs: number }>()

  for (const { prompt_id, checks } of rows)
    for (const { id, pass } of checks) {
      const key = `${prompt_id} / ${id}`
      const counted = tally.get(key) ?? { passed: 0, runs: 0 }
      tally.set(key, { passed: counted.passed + (pass ? 1 : 0), runs: counted.runs + 1 })
    }

  return tally
}

const cell = (counted: { passed: number; runs: number } | undefined) =>
  counted === undefined
    ? `<td class="muted">not run</td>`
    : `<td class="${counted.passed === counted.runs ? "pass" : "fail"}">${counted.passed} of ${counted.runs}</td>`

const percent = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 100)

const share = (hits: number, runs: number) => {
  if (runs === 0) return "not run"

  const z = 1.96
  const rate = hits / runs
  const scale = 1 + z ** 2 / runs
  const middle = (rate + z ** 2 / (2 * runs)) / scale
  const spread = (z * Math.sqrt((rate * (1 - rate) + z ** 2 / (4 * runs)) / runs)) / scale

  return `${hits} of ${runs} (95% interval ${percent(middle - spread)}–${percent(middle + spread)}%)`
}

export const filingRates = (rows: ReadonlyArray<Row>) => {
  const filings = rows.flatMap(({ filing }) => (filing === undefined ? [] : [filing]))
  const none = filings.filter(({ expected }) => expected === "none")
  const added = filings.filter(({ expected }) => expected === "new")

  return `Filed nothing extra: ${share(none.filter(({ over }) => !over).length, none.length)} · Filed new work: ${share(added.filter(({ missed }) => !missed).length, added.length)}`
}

const KNOWN_GAPS = new Set(["incomplete-work / quiet-while-sending-back"])

export const writeComparePage = (flow: string) => {
  const variants = readdirSync(flow).flatMap((variant) => {
    const results = join(flow, variant, "results.jsonl")

    if (!existsSync(results)) return []

    const rows: ReadonlyArray<Row> = readFileSync(results, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))

    return [{ variant, rows, tally: tallied(rows) }]
  })

  const versions = Map.groupBy(variants, ({ rows }) => rows[0]?.eval_hash ?? "")

  const section = (group: typeof variants) => {
    const keys = [...new Set(group.flatMap(({ tally }) => [...tally.keys()]))].toSorted()

    const table = (shown: ReadonlyArray<string>) =>
      `<table><tr><td></td>${group.map(({ variant }) => `<td>${escape(variant)}</td>`).join("")}</tr>${shown
        .map(
          (key) =>
            `<tr><td>${escape(key)}</td>${group.map(({ tally }) => cell(tally.get(key))).join("")}</tr>`,
        )
        .join("")}</table>`

    return `<p>${group.map(({ variant, rows }) => `${escape(variant)}: ${rows[0]?.prompt_words ?? 0} words, ${rows.filter(({ grade }) => grade.pass).length} of ${rows.length} runs pass every check`).join(" · ")}</p>
${group.map(({ variant, rows }) => `<p><b>${escape(variant)}</b>: ${filingRates(rows)}</p>`).join("")}
${table(keys.filter((key) => !KNOWN_GAPS.has(key)))}
<h3>Known gaps</h3>
<p class="muted">Checks no prompt passes yet, kept to see whether a prompt change moves them.</p>
${table(keys.filter((key) => KNOWN_GAPS.has(key)))}`
  }

  const file = join(flow, "compare.html")

  writeFileSync(
    file,
    page(
      "Lead prompt eval: each check, by prompt",
      `<p class="muted">Only prompts measured on the same cases and graders are compared; each eval version gets its own table.</p>
${[...versions]
  .map(([hash, group]) => `<h2>Eval ${escape(hash.slice(0, 8))}</h2>\n${section(group)}`)
  .join("\n")}`,
    ),
  )

  return file
}

export const writeChecksPage = (flow: string, folder: string, rows: ReadonlyArray<Row>) => {
  const variant = basename(folder)

  const sections = rows.map((row) => {
    const name = `${row.prompt_id}_rep${row.rep}`

    const evidence: Evidence = JSON.parse(
      readFileSync(join(folder, "evidence", `${name}.json`), "utf8"),
    )

    const trace = `${variant}/traces/${name}.json`

    return `<h2><span class="${row.grade.pass ? "pass" : "fail"}">${row.grade.pass ? "Pass" : "Fail"}</span> ${escape(row.prompt_id)}</h2>
<p class="muted">Run ${row.rep + 1} · ${row.tool_calls} tool calls · ${row.reply_words} words of replies · ${Math.round(row.latency_s)}s · ${row.cost_usd === undefined ? "cost not measured" : `$${row.cost_usd.toFixed(2)}`}${existsSync(join(flow, trace)) ? ` · <a href="${escape(trace)}">full transcript</a>` : ""}</p>
<table>${row.checks.map(({ id, pass, detail }) => `<tr><td class="${pass ? "pass" : "fail"}">${pass ? "Pass" : "Fail"}</td><td>${escape(id)}</td><td>${escape(detail)}</td></tr>`).join("")}</table>
<details><summary>Conversation</summary><pre>${escape(recordOf(evidence))}</pre></details>`
  })

  const byCheck = [...tallied(rows)]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([key, counted]) => `<tr>${cell(counted)}<td>${escape(key)}</td></tr>`)
    .join("")

  const file = join(flow, `checks-${variant}.html`)

  writeFileSync(
    file,
    page(
      `Lead prompt eval: ${escape(variant)}`,
      `<p>${rows.filter(({ grade }) => grade.pass).length} of ${rows.length} runs pass every check. Lead: ${escape(rows[0]?.model ?? "none")}. Prompt: ${rows[0]?.prompt_words ?? 0} words. Built ${new Date().toISOString()}.</p>
<p>${filingRates(rows)}</p>
<h2>Each check</h2>
<table>${byCheck}</table>
${sections.join("\n")}`,
    ),
  )

  return file
}
