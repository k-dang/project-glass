import {
  AgentHarness,
  backgroundReplyText,
  harnessProblem,
  isSettledHarness,
  listValues,
  localPlace,
  plainMessage,
  repositoryKey,
  threadLists,
  workplaceOf,
  isWaiting,
  type Transcript,
  type Turn,
  isListed,
} from "@glass/contracts"
import { Console, Effect, Match, Option, Predicate, Stdio, Stream } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { CliProblem, type Client, connect, first } from "./client"
import { print, rows } from "./output"
import { repo, repository as resolveRepository } from "./repository"

const idArgument = Argument.String("thread-id")

const messageArgument = Argument.String("message").pipe(
  Argument.withDescription("Message text or - for stdin."),
)

const wait = Flag.Boolean("wait").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Wait until the Thread stops working or needs an answer."),
)

const readMessage = Effect.fnUntraced(function* (input: string) {
  const text =
    input === "-"
      ? yield* (yield* Stdio.Stdio).stdin.pipe(Stream.decodeText(), Stream.mkString)
      : input

  if (!text.trim()) return yield* new CliProblem({ message: "Write a non-empty message." })

  return text.trim()
})

const list = Command.make(
  "list",
  {},
  Effect.fnUntraced(function* () {
    const client = yield* connect
    const threads = yield* first(threadLists(client.WatchThreads()))
    const standings = yield* first(listValues(client.WatchThreadStandings()))
    const byId = new Map(standings.map(({ threadId, standing }) => [threadId, standing._tag]))

    const items = threads.flatMap((thread) => {
      if (!isListed(thread)) return []
      const status = byId.get(thread.id) ?? "Unknown"
      const { id, name, branch, harness, place } = thread
      const repository = workplaceOf(thread)

      return [
        { id, name, repository, branch, harness, place, status, waiting: status === "Waiting" },
      ]
    })

    yield* print(items, (all) =>
      rows(
        all.map(
          ({ id, status, repository, name }) =>
            `${id}  ${status.padEnd(12)}  ${repository === null ? "No repository" : repositoryKey(repository)}  ${name}`,
        ),
        "No Threads.",
      ),
    )
  }),
).pipe(Command.withDescription("List Threads and their current status."))

const turnText = (turn: Turn) => {
  const lines = turn.parts.map((part) =>
    Match.valueTags(part, {
      Text: ({ text }) => text,
      Thinking: () => "",
      Steer: ({ message }) => `Steered: ${plainMessage(message)}`,
      ToolCall: ({ name, status }) => `[${name} · ${status}]`,
      Question: ({ questions, status }) =>
        `Question (${status}): ${questions.map((q) => q.question).join(" / ")}`,
      PermissionRequest: ({ toolName, status, inputSummary }) =>
        `Permission (${status}): ${toolName} ${inputSummary}`,
      BackgroundReply: backgroundReplyText,
    }),
  )

  const ending = turn.ended?.ending

  if (ending)
    lines.push(Predicate.isTagged(ending, "Failed") ? `Failed: ${ending.reason}` : ending._tag)

  return [`> ${plainMessage(turn.message)}`, ...lines].filter(Boolean).join("\n")
}

const transcriptText = ({ turns, queued, earlierTurns }: Transcript) =>
  rows(
    [
      ...(earlierTurns ? [`${earlierTurns} earlier Turns omitted.`] : []),
      ...turns.map(turnText),
      ...queued.map(({ message }) => `Queued: ${plainMessage(message)}`),
    ],
    "No messages yet.",
  )

const transcript = (client: Client, id: string) =>
  first(
    client
      .WatchTranscript({ threadId: id })
      .pipe(Stream.filter((update) => Predicate.isTagged(update, "Snapshot"))),
  )

const show = Command.make(
  "show",
  { threadId: idArgument },
  Effect.fnUntraced(function* (flags) {
    const client = yield* connect
    yield* print(yield* transcript(client, flags.threadId), transcriptText)
  }),
).pipe(Command.withDescription("Show the latest transcript page and queued messages."))

const waitForThread = Effect.fnUntraced(function* (client: Client, id: string) {
  const result = yield* first(
    client.WatchTranscript({ threadId: id }).pipe(
      Stream.filter(
        (update) =>
          Predicate.isTagged(update, "Snapshot") ||
          Predicate.isTagged(update, "TurnEnded") ||
          (Predicate.isTagged(update, "PartSet") && isWaiting(update.part)),
      ),
      Stream.mapEffect((update) =>
        Predicate.isTagged(update, "Snapshot") ? Effect.succeed(update) : transcript(client, id),
      ),
      Stream.map(({ turns, queued }) => {
        const turn = turns.at(-1) ?? null
        const waiting = turn?.parts.some(isWaiting) ?? false

        return { threadId: id, turn, waiting, queued: queued.length }
      }),
      Stream.filter(({ turn, waiting }) => waiting || turn === null || turn.ended !== null),
    ),
  )

  yield* print(result, ({ turn, waiting, queued }) =>
    [waiting ? `${id}  Waiting` : id, turn ? turnText(turn) : "", queued ? `${queued} queued` : ""]
      .filter(Boolean)
      .join("\n"),
  )
})

const waitCommand = Command.make(
  "wait",
  { threadId: idArgument },
  Effect.fnUntraced(function* (flags) {
    yield* waitForThread(yield* connect, flags.threadId)
  }),
).pipe(
  Command.withDescription(
    "Wait for work to finish or need input. Ctrl+C leaves the Thread running.",
  ),
)

const start = Command.make(
  "start",
  {
    message: messageArgument,
    repo,
    wait,
    base: Flag.String("base").pipe(
      Flag.optional,
      Flag.withDescription("Base branch (defaults to the repository default)."),
    ),
    harness: Flag.Literals("harness", AgentHarness.literals).pipe(
      Flag.withDefault("claude-code"),
      Flag.withDescription("Agent harness to run locally (default claude-code)."),
    ),
  },
  Effect.fnUntraced(function* (flags) {
    const task = yield* readMessage(flags.message)
    const target = yield* resolveRepository(flags.repo)
    const client = yield* connect
    const place = localPlace

    const baseBranch = Option.isSome(flags.base)
      ? flags.base.value
      : yield* client.GetNewThreadDefaultBranch({ place, repository: target })

    if (!baseBranch) return yield* new CliProblem({ message: "Choose a base branch with --base." })

    const harness = flags.harness

    const status = yield* first(
      client.WatchHarnesses({ place }).pipe(
        Stream.map((statuses) => statuses[harness]),
        Stream.filter(isSettledHarness),
      ),
    )

    if (!Predicate.isTagged(status, "Usable"))
      return yield* new CliProblem({ message: harnessProblem(harness, status) })

    const created = yield* client.CreateThread({
      checkout: { repository: target, baseBranch },
      place,
      harness,
      message: task,
      images: [],
      model: null,
      effort: null,
      permissionMode: null,
      localSkills: false,
    })

    if (!flags.wait) return yield* print(created, (thread) => thread.id)

    yield* Console.error(`Thread ${created.id}`)

    return yield* waitForThread(client, created.id)
  }),
).pipe(Command.withDescription("Start a local Thread in a linked checkout and print its ID."))

const send = Command.make(
  "send",
  { threadId: idArgument, message: messageArgument, wait },
  Effect.fnUntraced(function* (flags) {
    const message = yield* readMessage(flags.message)
    const client = yield* connect
    const threadId = flags.threadId
    yield* client.SendMessage({
      messageId: crypto.randomUUID(),
      threadId,
      message,
      images: [],
      feedback: [],
    })

    if (flags.wait) return yield* waitForThread(client, threadId)

    return yield* print({ threadId }, () => `Message accepted by ${threadId}.`)
  }),
).pipe(Command.withDescription("Send a message, queueing it if the Thread is working."))

const stop = Command.make(
  "stop",
  { threadId: idArgument },
  Effect.fnUntraced(function* (flags) {
    const client = yield* connect
    yield* client.StopTurn({ threadId: flags.threadId })
    yield* print({ threadId: flags.threadId }, () => `Sent stop to ${flags.threadId}.`)
  }),
).pipe(Command.withDescription("Stop the current Turn, as in the Thread composer."))

export const threadCommand = Command.make("thread").pipe(
  Command.withDescription("Read and manage Threads."),
  Command.withSubcommands([list, show, start, send, waitCommand, stop]),
)
