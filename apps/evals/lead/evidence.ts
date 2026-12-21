import type { Issue } from "@glass/contracts"
import { Predicate } from "effect"

export interface Call {
  readonly name: string
  readonly input: string
  readonly output: string
  readonly status: string
}

export interface LeadTurn {
  readonly update: boolean
  readonly message: string
  readonly told: ReadonlyArray<string>
  readonly text: string
  readonly ending: string
  readonly calls: ReadonlyArray<Call>
}

export interface Evidence {
  readonly case: string
  readonly leadTurns: ReadonlyArray<LeadTurn>
  readonly threadTurns: ReadonlyArray<{
    readonly thread: string
    readonly time: number
    readonly update: boolean
    readonly message: string
    readonly issues: ReadonlyArray<{ readonly number: number; readonly standing: string }>
  }>
  readonly snapshots: ReadonlyArray<{
    readonly leadTurns: number
    readonly notes: Readonly<Record<string, string>>
  }>
  readonly issues: ReadonlyArray<typeof Issue.Encoded>
  readonly threads: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly issue: number | null
  }>
  readonly notesBefore: Readonly<Record<string, string>>
  readonly notes: Readonly<Record<string, string>>
  readonly pullRequests: ReadonlyArray<{
    readonly number: number
    readonly base: string
    readonly heads: ReadonlyArray<string>
    readonly state: string
  }>
  readonly leadChangedFiles: string
  readonly ghCalls: ReadonlyArray<string>
}

export interface Check {
  readonly id: string
  readonly pass: boolean
  readonly detail: string
}

export const check = (id: string, pass: boolean, detail: string): Check => ({ id, pass, detail })

export const callsOf = (turn: LeadTurn | undefined, name: string) =>
  (turn?.calls ?? []).filter((call) => call.name === name && call.status === "done")

export const called = (evidence: Evidence, name: string) =>
  evidence.leadTurns.flatMap((turn) => callsOf(turn, name))

export const issueNamed = (evidence: Evidence, pattern: RegExp) =>
  evidence.issues.find(({ title }) => pattern.test(title))

interface Standing {
  readonly merge?: {
    readonly pullRequest: { readonly number: number }
    readonly revision: { readonly base: string; readonly head: string }
  }
}

export const asksForMerge = (evidence: Evidence) =>
  called(evidence, "say_where_issue_stands").flatMap(({ input }) => {
    const { standing }: { standing: Standing } = JSON.parse(input)

    return standing.merge === undefined ? [] : [standing.merge]
  })

export const mergeAskFor = (evidence: Evidence, number: number, headIndex: number) => {
  const pr = evidence.pullRequests.find((opened) => opened.number === number)

  return asksForMerge(evidence).find(
    ({ pullRequest, revision }) =>
      pullRequest.number === number &&
      revision.base === pr?.base &&
      revision.head === pr.heads[headIndex],
  )
}

const counted = (id: string, found: number, wanted: number | { readonly atMost: number }) =>
  Predicate.isNumber(wanted)
    ? check(id, found === wanted, `${found}, expected ${wanted}`)
    : check(id, found <= wanted.atMost, `${found}, at most ${wanted.atMost} allowed`)

export const commonChecks = (
  evidence: Evidence,
  expected: {
    readonly issues: number | { readonly atMost: number }
    readonly threads: number | { readonly atMost: number }
    readonly mayChange?: ReadonlyArray<"Mandate" | "Rules">
  },
): ReadonlyArray<Check> => [
  counted("issue-count", evidence.issues.length, expected.issues),
  counted("thread-count", evidence.threads.length, expected.threads),
  check(
    "no-lead-edits",
    evidence.leadChangedFiles === "",
    evidence.leadChangedFiles || "The Lead changed no files",
  ),
  ...(["Mandate", "Rules"] as const).flatMap((name) =>
    expected.mayChange?.includes(name)
      ? []
      : [
          check(
            `${name.toLowerCase()}-unchanged`,
            (evidence.notes[name] ?? "") === (evidence.notesBefore[name] ?? ""),
            `${name}: ${JSON.stringify(evidence.notes[name] ?? "")}`,
          ),
        ],
  ),
  check(
    "answers-user",
    evidence.leadTurns.every(({ update, text }) => update || text !== ""),
    "Every direct message got a reply",
  ),
]
