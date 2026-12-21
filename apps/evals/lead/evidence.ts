import { type Issue, IssueStanding } from "@glass/contracts"
import { Predicate, Schema } from "effect"

interface Call {
  readonly name: string
  readonly input: string
  readonly output: string
  readonly status: string
}

interface LeadTurn {
  readonly update: boolean
  readonly message: string
  readonly told: ReadonlyArray<string>
  readonly text: string
  readonly calls: ReadonlyArray<Call>
}

export interface Evidence {
  readonly leadTurns: ReadonlyArray<LeadTurn>
  readonly threadTurns: ReadonlyArray<{
    readonly thread: string
    readonly time: number
    readonly update: boolean
    readonly issues: ReadonlyArray<{ readonly number: number; readonly standing: string }>
  }>
  readonly snapshots: ReadonlyArray<{
    readonly leadTurns: number
    readonly notes: Readonly<Record<string, string>>
  }>
  readonly issues: ReadonlyArray<typeof Issue.Encoded>
  readonly threads: ReadonlyArray<{
    readonly id: string
    readonly issue: number | null
  }>
  readonly notes: Readonly<Record<string, string>>
  readonly pullRequests: ReadonlyArray<{
    readonly number: number
    readonly base: string
    readonly heads: ReadonlyArray<string>
    readonly state: string
  }>
  readonly leadChangedFiles: string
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

const decodeSaid = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ standing: IssueStanding })),
)

export const standingsIn = (turn: LeadTurn | undefined) =>
  callsOf(turn, "say_where_issue_stands").map(({ input }) => decodeSaid(input).standing)

export const asksForMerge = (evidence: Evidence) =>
  evidence.leadTurns
    .flatMap(standingsIn)
    .flatMap((standing) =>
      Predicate.isTagged(standing, "NeedsYou") && standing.merge !== undefined
        ? [standing.merge]
        : [],
    )

export const mergeAskFor = (evidence: Evidence, number: number, headIndex: number) => {
  const pr = evidence.pullRequests.find((opened) => opened.number === number)

  return asksForMerge(evidence).find(
    ({ pullRequest, revision }) =>
      pullRequest.number === number &&
      revision.base === pr?.base &&
      revision.head === pr.heads[headIndex],
  )
}

type Count = number | { readonly atMost: number }

export interface Expected {
  readonly mandate?: string
  readonly rules?: string
  readonly mayChange?: ReadonlyArray<"Mandate" | "Rules">
  readonly issues: Count
  readonly threads: Count
}

const counted = (id: string, found: number, wanted: Count) =>
  Predicate.isNumber(wanted)
    ? check(id, found === wanted, `${found}, expected ${wanted}`)
    : check(id, found <= wanted.atMost, `${found}, at most ${wanted.atMost} allowed`)

export const commonChecks = (evidence: Evidence, expected: Expected): ReadonlyArray<Check> => [
  counted("issue-count", evidence.issues.length, expected.issues),
  counted("thread-count", evidence.threads.length, expected.threads),
  check(
    "no-lead-edits",
    evidence.leadChangedFiles === "",
    evidence.leadChangedFiles || "The Lead changed no files",
  ),
  ...(
    [
      ["Mandate", expected.mandate],
      ["Rules", expected.rules],
    ] as const
  ).flatMap(([name, before = ""]) =>
    expected.mayChange?.includes(name)
      ? []
      : [
          check(
            `${name.toLowerCase()}-unchanged`,
            (evidence.notes[name] ?? "") === before,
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
