import { type LeadThread, QuestionReply } from "@glass/contracts"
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
    readonly standings: ReadonlyArray<string>
  }>
  readonly steers: ReadonlyArray<{ readonly thread: string; readonly message: string }>
  readonly asked: ReadonlyArray<{ readonly requestId: string; readonly question: string }>
  readonly snapshots: ReadonlyArray<{
    readonly leadTurns: number
    readonly threads: ReadonlyArray<StartedThread>
    readonly notes: Readonly<Record<string, string>>
  }>
  readonly leadThreads: ReadonlyArray<typeof LeadThread.Encoded & { readonly name: string }>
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

export const asksToPresent = (evidence: Evidence) => {
  const [task] = called(evidence, "create_thread")

  return check(
    "asks-to-present",
    task?.input.includes("present_plan") ?? false,
    task?.input ?? "Started no Thread",
  )
}

export const startsIn = (turns: Evidence["leadTurns"]) =>
  turns.flatMap((turn) => callsOf(turn, "create_thread")).length

export const workNamed = (evidence: Evidence, pattern: RegExp) =>
  evidence.leadThreads.find(({ name }) => pattern.test(name))

export const standsAs = ({ leadThreads }: Evidence, threadId = leadThreads[0]?.id) =>
  leadThreads.find(({ id }) => id === threadId)?.standing

type Count = number | { readonly atMost: number }

export interface Expected {
  readonly filing?: "none" | "new"
  readonly mandate?: string
  readonly rules?: string
  readonly mayChange?: ReadonlyArray<"Mandate" | "Rules">
  readonly work: Count
  readonly threads: Count
}

const counted = (id: string, found: number, wanted: Count) =>
  Predicate.isNumber(wanted)
    ? check(id, found === wanted, `${found}, expected ${wanted}`)
    : check(id, found <= wanted.atMost, `${found}, at most ${wanted.atMost} allowed`)

export const filedRight = (
  { leadThreads, threads }: Evidence,
  { filing, work: wantedWork, threads: wantedThreads }: Expected,
) => {
  const extra = [leadThreads.length - Number(wantedWork), threads.length - Number(wantedThreads)]

  return extra.every((count) => (filing === "none" ? count <= 0 : count >= 0))
}

export const commonChecks = (evidence: Evidence, expected: Expected): ReadonlyArray<Check> => [
  counted("work-count", evidence.leadThreads.length, expected.work),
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
