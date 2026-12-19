import type { ThreadError } from "@glass/contracts"
import {
  Data,
  Duration,
  Effect,
  Predicate,
  Queue,
  Schedule,
  type Scope,
  Sink,
  Stream,
} from "effect"
import { HOST_PROTOCOL, type HostEvent, type JournalEntry } from "./agentHost/protocol"
import type { GlassToolRelay, ToolCallOrigin } from "./mcp/GlassToolRelay"
import type { HostClient } from "./Placement"

export const JOURNAL_APPEND_WINDOW = Duration.millis(50)

const MAX_APPEND_BATCH = 256

interface JournalBatch {
  readonly entries: Array<JournalEntry>
  readonly flush: boolean
}

const isAppend = ({ event }: JournalEntry) => Predicate.isTagged(event, "PartAppended")

const batchJournalEntries = <E, R>(stream: Stream.Stream<JournalEntry, E, R>) =>
  stream.pipe(
    Stream.aggregateWithin(
      Sink.foldArray(
        (): JournalBatch => ({ entries: [], flush: false }),
        ({ entries, flush }) => !flush && entries.length < MAX_APPEND_BATCH,
        (batch, chunk) => {
          batch.entries.push(...chunk)

          return Effect.succeed(
            chunk.every(isAppend) ? batch : { entries: batch.entries, flush: true },
          )
        },
      ),
      Schedule.spaced(JOURNAL_APPEND_WINDOW),
    ),
    Stream.map(({ entries }) => entries),
    Stream.filter((entries) => entries.length > 0),
  )

class IncompatibleHost extends Data.TaggedError("IncompatibleHost")<{
  readonly protocol: number | null
}> {}

export interface JournalPosition {
  readonly host: string
  readonly saved: number
}

export const greet = (client: HostClient) =>
  client.Hello().pipe(
    Effect.catchDefect((defect) =>
      String(defect).includes("Unknown request tag: Hello")
        ? Effect.fail(new IncompatibleHost({ protocol: null }))
        : Effect.die(defect),
    ),
    Effect.flatMap(({ host, protocol }) =>
      protocol === HOST_PROTOCOL
        ? Effect.succeed(host)
        : Effect.fail(new IncompatibleHost({ protocol })),
    ),
  )

export interface SavedThrough {
  readonly host: string
  readonly through: number
}

export const journalOn = (client: HostClient, position: JournalPosition) => {
  const { host, saved: after } = position

  return {
    position,
    stream: client.WatchJournal({ host, after }),
    acknowledge: (through: number) => client.Acknowledge({ host, through }),
  }
}

export const followJournal = (
  save: (
    threadId: string,
    events: ReadonlyArray<HostEvent>,
    journal: SavedThrough,
  ) => Effect.Effect<void, ThreadError>,
  { position, stream, acknowledge }: ReturnType<typeof journalOn>,
  savedByThread?: Effect.Effect<ReadonlyMap<string, number>>,
) =>
  Effect.gen(function* () {
    const savedBefore = savedByThread === undefined ? undefined : yield* savedByThread
    const pending = yield* Queue.sliding<number>(1)
    yield* Queue.offer(pending, position.saved)

    const send = Queue.take(pending).pipe(Effect.flatMap(acknowledge), Effect.forever)

    const receive = batchJournalEntries(stream).pipe(
      Stream.runForEach((entries) =>
        Effect.gen(function* () {
          const unsaved = entries.filter(
            ({ threadId, sequence }) => sequence > (savedBefore?.get(threadId) ?? position.saved),
          )

          for (const [threadId, saved] of Map.groupBy(unsaved, (entry) => entry.threadId)) {
            const newest = saved.at(-1)

            if (newest !== undefined)
              yield* save(
                threadId,
                saved.map(({ event }) => event),
                { host: position.host, through: newest.sequence },
              )
          }

          const last = entries.at(-1)

          if (last === undefined) return

          yield* Queue.offer(pending, last.sequence)
        }),
      ),
    )

    yield* Effect.raceFirst(send, receive)
  })

export const followHost = (
  client: HostClient,
  position: JournalPosition,
  options: {
    readonly save: Parameters<typeof followJournal>[0]
    readonly savedByThread?: Effect.Effect<ReadonlyMap<string, number>>
    readonly relay: GlassToolRelay["Service"]
    readonly origin: ToolCallOrigin
    readonly calls: Scope.Scope
  },
) =>
  Effect.gen(function* () {
    const { save, savedByThread, relay, origin, calls } = options

    yield* client.OfferGlassTools({ host: position.host, tools: yield* relay.tools })

    const toolCalls = client.WatchToolCalls({ host: position.host }).pipe(
      Stream.runForEach((call) =>
        relay.answer(origin, call).pipe(
          Effect.flatMap((result) =>
            client.AnswerToolCall({ host: position.host, callId: call.callId, result }),
          ),
          Effect.ignore,
          Effect.forkIn(calls),
        ),
      ),
    )

    return Effect.all(
      [followJournal(save, journalOn(client, position), savedByThread), toolCalls],
      {
        concurrency: "unbounded",
        discard: true,
      },
    )
  })
