import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import type { Check, Evidence } from "./evidence"
import { recordOf } from "./judge"

interface Row {
  readonly prompt_id: string
  readonly rep: number
  readonly grade: { readonly pass: number }
  readonly checks: ReadonlyArray<Check>
  readonly model: string
  readonly cost_usd?: number
  readonly latency_s: number
  readonly tool_calls: number
  readonly reply_words: number
  readonly prompt_words: number
}

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;")

const style = `body{font:15px/1.5 system-ui;max-width:900px;margin:32px auto;padding:0 20px;color:#1c1c1c;background:#fff}
h2{margin:36px 0 4px;font-size:19px}table{border-collapse:collapse;width:100%}td{border-top:1px solid #ddd;padding:6px 10px 6px 0;vertical-align:top}
.pass{color:#17663a}.fail{color:#b3261e;font-weight:600}.muted{color:#666}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f5f5;padding:14px;font-size:13px}
@media(prefers-color-scheme:dark){body{background:#161616;color:#e6e6e6}pre{background:#222}td{border-color:#333}.pass{color:#6fcf97}.fail{color:#ff8a80}.muted{color:#999}}`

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

  const tally = new Map<string, { passed: number; runs: number }>()

  for (const { prompt_id, checks } of rows)
    for (const { id, pass } of checks) {
      const key = `${prompt_id} / ${id}`
      const counted = tally.get(key) ?? { passed: 0, runs: 0 }
      tally.set(key, { passed: counted.passed + (pass ? 1 : 0), runs: counted.runs + 1 })
    }

  const byCheck = [...tally]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(
      ([key, { passed, runs }]) =>
        `<tr><td class="${passed === runs ? "pass" : "fail"}">${passed} of ${runs}</td><td>${escape(key)}</td></tr>`,
    )
    .join("")

  const file = join(flow, `checks-${variant}.html`)

  writeFileSync(
    file,
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Lead prompt eval: ${variant}</title><style>${style}</style>
<h1>Lead prompt eval: ${variant}</h1>
<p>${rows.filter(({ grade }) => grade.pass).length} of ${rows.length} runs pass every check. Lead: ${escape(rows[0]?.model ?? "none")}. Prompt: ${rows[0]?.prompt_words ?? 0} words. Built ${new Date().toISOString()}.</p>
<h2>Each check</h2>
<table>${byCheck}</table>
${sections.join("\n")}</html>`,
  )

  return file
}
