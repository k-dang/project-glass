import {
  type AgentHarness,
  PartSet,
  TextPart,
  ThinkingPart,
  ToolCallPart,
  TurnDone,
  TurnEnded,
  type TurnEnding,
  type TurnPart,
  TurnFailed,
  TurnStarted,
  TurnStopped,
} from "@glass/contracts"
import { Config, Data, DateTime, Effect, Tracer } from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import type { HostEvent } from "../src/agentHost/protocol"
import { NewId } from "../src/NewId"
import { Transcripts } from "../src/Transcripts"
import { DEMO_REPOSITORY, demoBranch, scaledSettledPullRequest } from "./demoPullRequests"
import { lines } from "./demoScript"

const scaleKeys = ["threads", "turns", "prs", "busy", "settled", "files", "heavy"] as const

type ScaleKey = (typeof scaleKeys)[number]

export type FakeScale = Readonly<Record<ScaleKey, number>>

export const noScale: FakeScale = {
  threads: 0,
  turns: 1,
  prs: 0,
  busy: 0,
  settled: 0,
  files: 0,
  heavy: 0,
}

class FakeScaleError extends Data.TaggedError("FakeScaleError")<{
  readonly message: string
}> {}

const example = "threads=500,turns=40,busy=3"

const isScaleKey = (key: string): key is ScaleKey => scaleKeys.some((known) => known === key)

const parseFakeScale = Effect.fnUntraced(function* (spec: string) {
  const scale: Record<ScaleKey, number> = { ...noScale }
  const given = new Set<ScaleKey>()

  for (const entry of spec.split(",").map((part) => part.trim())) {
    if (entry === "") continue

    const [key = "", value, ...rest] = entry.split("=").map((part) => part.trim())

    if (!isScaleKey(key))
      return yield* new FakeScaleError({
        message: `GLASS_FAKE_SCALE has an unknown key "${key}". Use ${scaleKeys.join(", ")}, as in ${example}.`,
      })

    if (
      value === undefined ||
      rest.length > 0 ||
      !/^\d+$/.test(value) ||
      !Number.isSafeInteger(Number(value))
    )
      return yield* new FakeScaleError({
        message: `GLASS_FAKE_SCALE needs a whole number for ${key}, as in ${key}=3; it got "${entry}".`,
      })

    if (given.has(key))
      return yield* new FakeScaleError({ message: `GLASS_FAKE_SCALE gives ${key} twice.` })

    given.add(key)
    scale[key] = Number(value)
  }

  if (scale.settled > scale.threads)
    return yield* new FakeScaleError({
      message: `GLASS_FAKE_SCALE settles ${scale.settled} Threads but seeds only ${scale.threads}.`,
    })

  return scale
})

export const fakeScale = Config.String("GLASS_FAKE_SCALE").pipe(
  Config.withDefault(""),
  Effect.flatMap(parseFakeScale),
)

const topics = [
  "retry-backoff",
  "login-redirect",
  "cache-eviction",
  "search-index",
  "upload-progress",
  "webhook-signature",
  "rate-limiter",
  "session-timeout",
  "csv-export",
  "dark-mode-contrast",
  "flaky-sync-test",
  "slow-dashboard-query",
]

const reply = (turn: number) =>
  lines(
    `Step ${turn + 1}: I traced the change through the handler, the service and its tests.`,
    "",
    "- The handler only validates input and hands off to the service.",
    "- The service reads the saved rows, applies the change, and writes them back in one transaction.",
    "- The tests cover the happy path; I added one for the empty case.",
    "",
    "```ts",
    `export const step${turn + 1} = (rows: ReadonlyArray<Row>) => rows.filter((row) => row.active)`,
    "```",
    "",
    "Everything passes locally. Tell me if you want the follow-up split into its own PR.",
  )

const unusualEndings = [
  { ending: TurnDone.make({}), seen: false },
  { ending: TurnFailed.make({ reason: "The agent exited with code 1." }), seen: false },
  { ending: TurnStopped.make({}), seen: true },
]

const endingOf = (thread: number) =>
  unusualEndings[thread % 50] ?? { ending: TurnDone.make({}), seen: true }

const TURN_MINUTES = 3

const sentAtOf = (startedAt: DateTime.Utc, turn: number) =>
  DateTime.add(startedAt, { minutes: turn * TURN_MINUTES })

const endOf = (startedAt: DateTime.Utc, turn: number) =>
  DateTime.add(sentAtOf(startedAt, turn), { minutes: TURN_MINUTES - 1 })

const lightParts = (turnId: string, turn: number): ReadonlyArray<TurnPart> => [
  ThinkingPart.make({ text: "Reading the relevant files before changing anything." }),
  ToolCallPart.make({
    toolCallId: `scale-${turnId}`,
    name: "bash",
    inputSummary: "pnpm test",
    input: JSON.stringify({ command: "pnpm test" }),
    output: "Test Files  12 passed (12)\n     Tests  148 passed (148)",
    status: "done",
    parentToolCallId: null,
  }),
  TextPart.make({ text: reply(turn) }),
]

const HEAVY_STEPS = 36

const heavyReply = (name: string, turn: number) =>
  lines(
    `${name}, step ${turn + 1}: the branch is up to date and every check passes.`,
    "",
    ...Array.from({ length: 8 }, (_, index) =>
      lines(
        `**Change ${index + 1}:** \`handler${index}.ts\` had moved to \`service${index}.ts\`, so I kept this branch's version and made the change in \`src/services/service${index}.ts\`. See [the PR](https://github.com/octo-org/hello-world/pull/${index + 1}).`,
        "",
        "- The handler only validates input and hands off to the **service**.",
        "- The service applies the change and writes `rows` back in one transaction.",
        "",
      ),
    ),
    "| Check | Result |",
    "| --- | --- |",
    "| server | pass |",
    "| desktop | pass |",
    "",
    "```ts",
    ...Array.from(
      { length: 12 },
      (_, index) => `const step${index} = rows.filter((row) => row.active)`,
    ),
    "```",
  )

const heavyParts =
  (name: string) =>
  (turnId: string, turn: number): ReadonlyArray<TurnPart> => [
    ...Array.from({ length: HEAVY_STEPS }, (_, step) => [
      TextPart.make({ text: `Now I'll check \`file${step}.ts\` and its callers.` }),
      ThinkingPart.make({ text: "The callers decide what this may return. ".repeat(12) }),
      ToolCallPart.make({
        toolCallId: `heavy-${turnId}-${step}`,
        name: "bash",
        inputSummary: `rg -n step${step} src`,
        input: JSON.stringify({ command: `rg -n step${step} src` }),
        output: `src/services/file${step}.ts:12: rows.filter((row) => row.active)\n`.repeat(60),
        status: "done",
        parentToolCallId: null,
      }),
    ]).flat(),
    TextPart.make({ text: heavyReply(name, turn) }),
  ]

const transcriptOf = (
  turns: number,
  startedAt: DateTime.Utc,
  lastEnding: TurnEnding,
  partsOf = lightParts,
) =>
  Array.from({ length: turns }, (_, turn): ReadonlyArray<HostEvent> => {
    const turnId = randomUUID()
    const sentAt = sentAtOf(startedAt, turn)

    return [
      TurnStarted.make({
        turnId,
        message:
          turn === 0 ? "Pick up the next piece of this work." : `Keep going with step ${turn + 1}.`,
        images: [],
        context: null,
        feedback: [],
        sentAt,
      }),
      ...partsOf(turnId, turn).map((part, index) => PartSet.make({ turnId, index, part })),
      TurnEnded.make({
        turnId,
        ended: {
          at: endOf(startedAt, turn),
          ending: turn === turns - 1 ? lastEnding : TurnDone.make({}),
        },
      }),
    ]
  }).flat()

export const seedScaledThreads = Effect.fnUntraced(function* (scale: FakeScale, folder: string) {
  const sql = yield* SqlClient.SqlClient
  const transcripts = yield* Transcripts
  const newId = yield* NewId
  const now = yield* DateTime.now
  const harnesses: ReadonlyArray<AgentHarness> = ["pi", "pi", "pi", "claude-code"]
  const saved = new Map<TurnEnding["_tag"], { readonly id: string; readonly thread: number }>()

  const copyTranscript = (
    from: { readonly id: string; readonly thread: number },
    to: string,
    thread: number,
  ) => {
    const suffix = `-${thread + 1}`
    const later = `${thread - from.thread} hours`

    return sql`
        INSERT INTO thread_turn (
          id, thread_id, message, sent_at, phase, ended, images, context, feedback, unprompted,
          host_ended, harness, model
        )
        SELECT
          id || ${suffix}, ${to}, message, strftime('%Y-%m-%dT%H:%M:%fZ', sent_at, ${later}), phase,
          json_set(
            ended, '$.at', strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(ended, '$.at'), ${later})
          ),
          images, context, feedback, unprompted, host_ended,
          (SELECT harness FROM thread WHERE id = ${to}), model
        FROM thread_turn WHERE thread_id = ${from.id} ORDER BY rowid
      `.pipe(
      Effect.andThen(sql`
        INSERT INTO thread_turn_part (turn_id, position, part)
        SELECT
          p.turn_id || ${suffix}, p.position,
          CASE json_extract(p.part, '$._tag')
            WHEN 'ToolCall'
              THEN json_set(p.part, '$.toolCallId', json_extract(p.part, '$.toolCallId') || ${suffix})
            ELSE p.part
          END
        FROM thread_turn_part p JOIN thread_turn t ON t.id = p.turn_id
        WHERE t.thread_id = ${from.id} ORDER BY t.rowid, p.position
      `),
    )
  }

  const insertThread = (thread: {
    readonly id: string
    readonly name: string
    readonly harness: (typeof harnesses)[number]
    readonly createdAt: DateTime.Utc
    readonly seen: boolean
    readonly branch: string | null
  }) =>
    sql`INSERT INTO thread ${sql.insert({
      id: thread.id,
      name: thread.name,
      owner: DEMO_REPOSITORY.owner,
      repo: DEMO_REPOSITORY.repo,
      base_branch: "main",
      harness: thread.harness,
      folder,
      created_at: DateTime.formatIso(thread.createdAt),
      branch: thread.branch,
      turn_seen_at: thread.seen
        ? DateTime.formatIso(endOf(thread.createdAt, scale.turns - 1))
        : null,
    })}`

  yield* sql.withTransaction(
    Effect.gen(function* () {
      for (let thread = 0; thread < scale.threads; thread++) {
        const name = `scale/${topics[thread % topics.length]}-${thread + 1}`
        const id = newId(name)
        const { ending, seen } = endingOf(thread)

        const createdAt = DateTime.subtract(now, {
          hours: scale.threads - thread,
          minutes: scale.turns * TURN_MINUTES,
        })

        yield* insertThread({
          id,
          name,
          harness: harnesses[thread % harnesses.length]!,
          createdAt,
          seen,
          branch:
            thread < scale.settled ? demoBranch(scaledSettledPullRequest(thread).title) : null,
        })

        const template = saved.get(ending._tag)

        if (template === undefined) {
          yield* transcripts.save(id, transcriptOf(scale.turns, createdAt, ending))
          saved.set(ending._tag, { id, thread })
        } else yield* copyTranscript(template, id, thread)
      }

      let firstHeavy: { readonly id: string; readonly name: string } | undefined

      for (let thread = 1; thread <= scale.heavy; thread++) {
        const name = `heavy/transcript-${thread}`
        const id = newId(name)
        const createdAt = DateTime.subtract(now, { minutes: scale.turns * TURN_MINUTES })

        yield* insertThread({
          id,
          name,
          harness: "claude-code",
          createdAt,
          seen: true,
          branch: null,
        })

        if (firstHeavy === undefined) {
          yield* transcripts.save(
            id,
            transcriptOf(scale.turns, createdAt, TurnDone.make({}), heavyParts(name)),
          )
          firstHeavy = { id, name }
        } else {
          yield* copyTranscript({ id: firstHeavy.id, thread }, id, thread)
          yield* sql`
            UPDATE thread_turn_part SET part = replace(part, ${firstHeavy.name}, ${name})
            WHERE turn_id IN (SELECT id FROM thread_turn WHERE thread_id = ${id})
          `
        }
      }
    }),
  )
}, Effect.withTracer(Tracer.nativeTracer))
