import {
  AgentHarness,
  applyTranscriptUpdate,
  emptyTranscript,
  endTurnEvents,
  TurnCutOff,
  type Turn,
  type TurnPart,
} from "@glass/contracts"
import { DateTime, Effect, Match, Predicate, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { readdirSync, readFileSync } from "node:fs"
import { basename, join } from "node:path"
import { HostEvent } from "../src/agentHost/protocol"
import { NewId } from "../src/NewId"
import { Transcripts } from "../src/Transcripts"
import { DEMO_REPOSITORY } from "./demoPullRequests"
import { REPLAYED_PREFIX } from "./galleryReplay"

export const ReplayedTranscript = Schema.fromJsonString(
  Schema.Struct({ harness: AgentHarness, events: Schema.Array(HostEvent) }),
)

const decodeTranscript = Schema.decodeUnknownSync(ReplayedTranscript)

const replayEvents = ({ scenario, events, lastAt }: Replayed, lastActivity: DateTime.Utc) => {
  const by = DateTime.distance(lastAt ?? lastActivity, lastActivity)

  return events.map((event): HostEvent => {
    if (!("turnId" in event)) return event

    const turnId = `${scenario}:${event.turnId}`

    if (Predicate.isTagged(event, "TurnStarted"))
      return { ...event, turnId, sentAt: DateTime.addDuration(event.sentAt, by) }

    if (Predicate.isTagged(event, "TurnEnded"))
      return {
        ...event,
        turnId,
        ended: { ...event.ended, at: DateTime.addDuration(event.ended.at, by) },
      }

    return { ...event, turnId }
  })
}

const partStates = (part: TurnPart): ReadonlyArray<string> =>
  Match.valueTags(part, {
    Text: () => ["Text"],
    Thinking: () => ["Thinking"],
    Steer: () => ["Steer"],
    ToolCall: ({ status, parentToolCallId }) => [
      `ToolCall ${status}`,
      ...(parentToolCallId === null ? [] : ["nested ToolCall"]),
    ],
    PermissionRequest: ({ status }) => [`PermissionRequest ${status}`],
    Question: ({ status }) => [`Question ${status}`],
    BackgroundReply: () => ["BackgroundReply"],
  })

const turnStates = (turn: Turn): ReadonlyArray<string> => [
  turn.ended === null ? "Turn running" : `Turn ${turn.ended.ending._tag}`,
  ...(turn.images.length > 0 ? ["images"] : []),
  ...turn.parts.flatMap(partStates),
]

const replayFrom = (file: string) => {
  const { harness, events } = decodeTranscript(readFileSync(file, "utf8"))

  const { turns, agentStatuses, backgroundTasks } = events.reduce(
    applyTranscriptUpdate,
    emptyTranscript,
  )

  const states = new Set([
    ...turns.flatMap(turnStates),
    ...(agentStatuses.length > 0 ? ["agent statuses"] : []),
    ...(backgroundTasks.length > 0 ? ["background tasks"] : []),
  ])

  const last = turns.at(-1)
  const lastAt = last?.ended?.at ?? last?.sentAt

  const cutOff = turns.flatMap((turn) =>
    turn.ended === null
      ? endTurnEvents(turn.id, turn.parts, { at: turn.sentAt, ending: TurnCutOff.make({}) })
      : [],
  )

  return {
    scenario: basename(file, ".json"),
    harness,
    states,
    lastAt,
    events: [...events, ...cutOff],
  }
}

type Replayed = ReturnType<typeof replayFrom>

const distinct = (replays: ReadonlyArray<Replayed>) => {
  const shown = new Set<string>()

  return replays
    .toSorted((a, b) => b.states.size - a.states.size || a.scenario.localeCompare(b.scenario))
    .filter(({ harness, states }) => {
      const fresh = [...states].flatMap((state) => {
        const key = `${harness} ${state}`

        return shown.has(key) ? [] : [key]
      })

      for (const state of fresh) shown.add(state)

      return fresh.length > 0
    })
}

export const seedReplayedThreads = (directory: string, folder: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const transcripts = yield* Transcripts
    const newId = yield* NewId
    let lastActivity = yield* DateTime.now

    const replays = readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .map((file) => replayFrom(join(directory, file)))

    for (const replay of distinct(replays)) {
      const { scenario, harness } = replay
      const events = replayEvents(replay, lastActivity)

      const createdAt =
        events.find((event) => Predicate.isTagged(event, "TurnStarted"))?.sentAt ?? lastActivity

      lastActivity = DateTime.subtract(createdAt, { milliseconds: 1 })

      const name = `${REPLAYED_PREFIX}${harness}/${scenario}`
      const id = newId(name)
      yield* sql`INSERT INTO thread ${sql.insert({
        id,
        name,
        owner: DEMO_REPOSITORY.owner,
        repo: DEMO_REPOSITORY.repo,
        base_branch: "main",
        branch: "main",
        harness,
        folder,
        created_at: DateTime.formatIso(createdAt),
      })}`
      yield* transcripts.save(id, events)
    }
  })
