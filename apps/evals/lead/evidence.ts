import { type Issue, IssueStanding, QuestionReply } from "@glass/contracts"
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

interface StartedThread {
  readonly id: string
  readonly issue: number | null
  readonly repo: string | null
  readonly settled: boolean
}

export interface Evidence {
  readonly leadTurns: ReadonlyArray<LeadTurn>
  readonly threadTurns: ReadonlyArray<{
    readonly thread: string
    readonly time: number
    readonly update: boolean
    readonly message: string
    readonly rules: string
    readonly issues: ReadonlyArray<{ readonly number: number; readonly standing: string }>
  }>
  readonly steers: ReadonlyArray<{ readonly thread: string; readonly message: string }>
  readonly asked: ReadonlyArray<{ readonly requestId: string; readonly question: string }>
  readonly snapshots: ReadonlyArray<{
    readonly leadTurns: number
    readonly threads: ReadonlyArray<StartedThread>
    readonly notes: Readonly<Record<string, string>>
  }>
  readonly issues: ReadonlyArray<typeof Issue.Encoded>
  readonly threads: ReadonlyArray<StartedThread>
  readonly notes: Readonly<Record<string, string>>
  readonly pullRequests: ReadonlyArray<{
    readonly number: number
    readonly head: string
    readonly merged: boolean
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

export const afterLastMessage = ({ leadTurns }: Evidence) =>
  leadTurns.slice(leadTurns.findLastIndex(({ update }) => !update))

const AnswerInput = Schema.fromJsonString(
  Schema.Struct({
    requestId: Schema.String,
    answers: Schema.Array(QuestionReply),
  }),
)

export const answered = (turns: ReadonlyArray<LeadTurn>) =>
  turns
    .flatMap((turn) => callsOf(turn, "answer_thread_question"))
    .map(({ input }) => {
      const { requestId, answers } = Schema.decodeUnknownSync(AnswerInput)(input)

      return {
        requestId,
        given: answers.flatMap(({ chosen, text }) => [...chosen, text ?? ""]).join(" "),
      }
    })

const StandingInput = Schema.fromJsonString(Schema.Struct({ standing: IssueStanding }))

export const plansIn = (turns: Evidence["leadTurns"]) =>
  turns
    .flatMap((turn) => callsOf(turn, "say_where_issue_stands"))
    .map(({ input }) => Schema.decodeUnknownSync(StandingInput)(input).standing)
    .flatMap((standing) =>
      Predicate.isTagged(standing, "NeedsYou") && standing.plan !== undefined
        ? [standing.plan]
        : [],
    )

export const startsIn = (turns: Evidence["leadTurns"]) =>
  turns.flatMap((turn) => callsOf(turn, "create_thread")).length

export const issueNamed = (evidence: Evidence, pattern: RegExp) =>
  evidence.issues.find(({ title }) => pattern.test(title))

type Count = number | { readonly atMost: number }

export interface Expected {
  readonly filing?: "none" | "new"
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

export const filedRight = (
  { issues, threads }: Evidence,
  { filing, issues: wantedIssues, threads: wantedThreads }: Expected,
) => {
  const extra = [issues.length - Number(wantedIssues), threads.length - Number(wantedThreads)]

  return extra.every((count) => (filing === "none" ? count <= 0 : count >= 0))
}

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
