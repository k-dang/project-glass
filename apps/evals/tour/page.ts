import { readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { escape, page, readRows, verdict } from "../report"
import { cases, OWNER, REPO } from "./cases"
import type { judge } from "./judge"
import { tourText, type WrittenTour, wordsOf } from "./tourText"

type Judged = Awaited<ReturnType<typeof judge>>

export interface Row {
  readonly prompt_id: string
  readonly rep: number
  readonly tour: WrittenTour
  readonly facts: Judged["facts"]
  readonly wrong_claims: Judged["wrongClaims"]
  readonly cost_usd: number
  readonly judge_cost_usd: number
  readonly eval_hash: string
}

export const rowsIn = (folder: string): ReadonlyArray<Row> => readRows(folder)

const mean = (values: ReadonlyArray<number>) =>
  values.reduce((sum, value) => sum + value, 0) / values.length

export const summaryOf = (rows: ReadonlyArray<Row>) => {
  const facts = rows.flatMap((row) => row.facts)
  const words = rows.map(({ tour }) => wordsOf(tour))

  return {
    runs: rows.length,
    prose: Math.round(mean(words.map(({ prose }) => prose))),
    intent: Math.round(mean(words.map(({ intent }) => intent))),
    perChapter: Math.round(mean(words.flatMap(({ perChapter }) => perChapter))),
    elsewhere: Math.round(mean(words.map(({ elsewhere }) => elsewhere))),
    facts: `${facts.filter(({ told }) => told).length} of ${facts.length}`,
    grounded: `${rows.filter((row) => row.wrong_claims.length === 0).length} of ${rows.length}`,
  }
}

const cells = (tag: "td" | "th", values: ReadonlyArray<string | number>) =>
  `<tr>${values.map((value) => `<${tag}>${escape(String(value))}</${tag}>`).join("")}</tr>`

const shared = (
  group: ReadonlyArray<{ readonly rows: ReadonlyArray<Row> }>,
  rows: ReadonlyArray<Row>,
) =>
  rows.filter((row) =>
    group.every((other) =>
      other.rows.some(({ prompt_id, rep }) => prompt_id === row.prompt_id && rep === row.rep),
    ),
  )

export const writePage = (flow: string) => {
  const variants = readdirSync(flow)
    .map((name) => ({ name, rows: rowsIn(join(flow, name)) }))
    .filter(({ rows }) => rows.length > 0)

  const versions = [...Map.groupBy(variants, ({ rows }) => rows[0]?.eval_hash ?? "")]

  const tables = versions.map(
    ([hash, group]) => `<h2>Eval ${escape(hash.slice(0, 8))}</h2>
<table>${cells("th", ["", "Tours", "Prose words per Tour", "Overview", "Per Chapter", "Other words per Tour", "Facts told", "Tours with no wrong claim"])}${group
      .map(({ name, rows }) =>
        cells("td", [name, ...Object.values(summaryOf(shared(group, rows)))]),
      )
      .join("")}</table>
<table>${cells("th", ["Prose words by PR", ...group.map(({ name }) => name)])}${cases
      .map(({ id }) =>
        cells("td", [
          id,
          ...group.map(({ rows }) =>
            rows
              .filter(({ prompt_id }) => prompt_id === id)
              .map(({ tour }) => wordsOf(tour).prose)
              .join(", "),
          ),
        ]),
      )
      .join("")}</table>`,
  )

  const tours = variants.flatMap(({ name, rows }) =>
    rows.map((row) => {
      const picked = cases.find(({ id }) => id === row.prompt_id)
      const words = wordsOf(row.tour)

      return `<h2>${escape(`${name}: ${row.prompt_id}`)}</h2>
<p class="muted"><a href="https://github.com/${OWNER}/${REPO}/pull/${picked?.number}">PR #${picked?.number}</a> · ${picked?.size} · run ${row.rep + 1} · ${words.prose} words of prose (overview ${words.intent}, Chapters ${words.perChapter.join(" + ")}) · ${words.elsewhere} other words</p>
<table>${row.facts.map(({ fact, told, reason }) => verdict(told, fact, reason)).join("")}${
        row.wrong_claims.length === 0
          ? verdict(true, "No wrong claims", "")
          : row.wrong_claims
              .map(({ claim, reason }) => verdict(false, `Wrong claim: ${claim}`, reason))
              .join("")
      }</table>
<details><summary>Tour</summary><pre>${escape(tourText(row.tour))}</pre></details>`
    }),
  )

  const file = join(flow, "tours.html")

  writeFileSync(
    file,
    page(
      "Tour prompt eval",
      `<p class="muted">Fewer prose words is better, as long as the facts are still told and nothing is wrong. Other words are Chapter titles, callouts, file summaries and visuals. Only prompts measured by the same eval share a table, and the averages cover only the runs that all of them have.</p>
${tables.join("\n")}
${tours.join("\n")}`,
    ),
  )

  return file
}
