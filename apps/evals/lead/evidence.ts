import { type Decision, QuestionReply } from "@glass/contracts"
import { Predicate, Schema } from "effect"
import { pullRequestUrl } from "./caseSteps"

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
  readonly name: string
  readonly repo: string | null
  readonly branch: string | null
  readonly settled: boolean
  readonly question: Decision | null
}

export interface Evidence {
  readonly leadTurns: ReadonlyArray<LeadTurn>
  readonly threadTurns: ReadonlyArray<{
    readonly thread: string
    readonly time: number
    readonly update: boolean
    readonly message: string
    readonly rules: string
  }>
  readonly steers: ReadonlyArray<{ readonly thread: string; readonly message: string }>
  readonly asked: ReadonlyArray<{ readonly requestId: string; readonly question: string }>
  readonly snapshots: ReadonlyArray<{
    readonly leadTurns: number
    readonly threads: ReadonlyArray<StartedThread>
  }>
  readonly threads: ReadonlyArray<StartedThread>
  readonly question: Decision | null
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
  evidence.threads.find(({ name }) => pattern.test(name))

const state = ({ name, settled, question }: StartedThread) =>
  `${name}: ${settled ? "settled" : "going"}${question === null ? "" : `, asks ${JSON.stringify(question)}`}`

const threadsAre = (
  id: string,
  { threads }: Pick<Evidence, "threads">,
  expected: (thread: StartedThread) => boolean,
) =>
  check(
    id,
    threads.length > 0 && threads.every(expected),
    threads.map(state).join("; ") || "Started no Thread",
  )

export const stillGoing = (evidence: Evidence) =>
  threadsAre("still-going", evidence, ({ settled, question }) => !settled && question === null)

export const endsSettled = (evidence: Evidence) =>
  threadsAre("ends-settled", evidence, ({ settled }) => settled)

export const asksAboutThread = (evidence: Pick<Evidence, "threads">) =>
  threadsAre("needs-you", evidence, ({ question }) => question !== null)

export const asksNothing = (evidence: Evidence) =>
  threadsAre("asks-nothing-at-the-end", evidence, ({ question }) => question === null)

export const asksWithoutThread = ({ question }: Evidence) =>
  check(
    "needs-you",
    question !== null,
    question === null ? "Asks nothing in Needs you" : JSON.stringify(question),
  )

export const tellsAboutPullRequest = (
  evidence: Evidence,
  number: number,
  turns = evidence.leadTurns,
) => {
  const head = evidence.pullRequests.find((pr) => pr.number === number)?.head
  const url = pullRequestUrl(number)
  const updates = turns.filter((turn) => turn.update)

  return check(
    "tells-user-about-pr",
    head !== undefined &&
      updates.some(
        (turn) =>
          turn.text
            .split(url)
            .slice(1)
            .some((suffix) => !/^\d/.test(suffix)) &&
          callsOf(turn, "read_pull_request").some(
            ({ input, output }) =>
              JSON.parse(input).pullRequest.number === number &&
              JSON.parse(output).revision.head === head,
          ),
      ),
    [
      `Expected PR #${number} at ${head ?? "missing head"}`,
      ...updates.map((turn) => turn.text || "No reply"),
    ].join(" | "),
  )
}

type Count = number | { readonly atMost: number }

export interface Expected {
  readonly filing?: "none" | "new"
  readonly mandate?: string
  readonly rules?: string
  readonly mayChange?: ReadonlyArray<"Mandate" | "Rules">
  readonly threads: Count
}

const counted = (id: string, found: number, wanted: Count) =>
  Predicate.isNumber(wanted)
    ? check(id, found === wanted, `${found}, expected ${wanted}`)
    : check(id, found <= wanted.atMost, `${found}, at most ${wanted.atMost} allowed`)

export const filedRight = ({ threads }: Evidence, { filing, threads: wanted }: Expected) => {
  const extra = threads.length - Number(wanted)

  return filing === "none" ? extra <= 0 : extra >= 0
}

export const commonChecks = (evidence: Evidence, expected: Expected): ReadonlyArray<Check> => [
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
