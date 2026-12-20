import {
  ACTIVITY_PAGE_SIZE,
  type InboxItem,
  type LoggedActivity,
  PullRequestList,
  type PullRequestSummary,
  referenceText,
  repositoryKey,
} from "@glass/contracts"
import { DateTime, Effect, Match, Predicate, Schema } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { CliProblem, connect, first } from "./client"
import { json, print, rows } from "./output"
import { prCommand } from "./pr"
import { threadCommand } from "./thread"

const status = Command.make(
  "status",
  {},
  Effect.fnUntraced(function* () {
    yield* connect
    yield* print({ connected: true }, () => "Connected to Glass.")
  }),
).pipe(Command.withDescription("Check the connection to the running Glass app."))

const inboxLine = (item: InboxItem) =>
  Match.valueTags(item, {
    Thread: ({ thread, reasons }) =>
      `${thread.id}  ${reasons.some((reason) => Predicate.isTagged(reason, "WaitingRequests")) ? "Waiting" : "Finished"}  ${thread.name}`,
    Issue: ({ lead, number, title }) => `${lead.name} #${number}  ${title}`,
    AgentInput: ({ askedBy, title }) => `${askedBy}  ${title}`,
    CheckIn: ({ askedBy, folder }) => `Check-in from ${askedBy}  ${folder}`,
    OutsideAgentRequest: ({ name }) => `Outside agent request  ${name}`,
    SwarmRecruit: ({ swarmId, inviter, member, objective }) =>
      `${objective.split("\n", 1)[0]}  ${inviter} wants to start ${member.name} (${member.harness}, ${member.resolvedModel ?? member.model ?? "default model"}, ${member.effort ?? "default effort"})  ${member.purpose ?? ""}  [${swarmId} ${member.threadId}]`,
    GlobalChat: () => "Global chat is waiting for an answer",
  })

const reviewRecruit = (approve: boolean) =>
  Command.make(
    approve ? "approve" : "decline",
    {
      id: Argument.String("swarm-id"),
      threadId: Argument.String("thread-id"),
    },
    Effect.fnUntraced(function* ({ id, threadId }) {
      const client = yield* connect
      const swarm = yield* client.ReviewSwarmRecruit({ id, threadId, approve })
      const member = swarm.members.find((m) => m.threadId === threadId)

      if (!member)
        return yield* new CliProblem({ message: "The reviewed agent is missing from the roster." })

      return yield* print(member, (m) => `${m.name}  ${m.state}  ${m.problem ?? ""}`)
    }),
  ).pipe(
    Command.withDescription(
      approve
        ? "Approve and start a proposed agent. This can incur charges."
        : "Decline a proposed agent.",
    ),
  )

const inbox = Command.make(
  "inbox",
  {},
  Effect.fnUntraced(function* () {
    const client = yield* connect
    const items = yield* first(client.WatchInbox())
    yield* print(items, (list) => rows(list.map(inboxLine), "Your Inbox is empty."))
  }),
).pipe(Command.withDescription("See what needs your attention."))

const prLine = (pr: PullRequestSummary) =>
  `${referenceText(pr.ref)}  ${pr.checks}  ${pr.isDraft ? "[draft] " : ""}${pr.title}`

const prs = Command.make(
  "prs",
  {},
  Effect.fnUntraced(function* () {
    const client = yield* connect
    const listings = yield* client.ListPullRequests()
    yield* print(listings, (all) => {
      const lines = PullRequestList.literals.flatMap((name) =>
        all[name].flatMap((listing) => {
          const group = listing.pullRequests.map((pr) => `${name}  ${prLine(pr)}`)

          if (Predicate.isTagged(listing, "RepositoryUnavailable"))
            group.push(`${repositoryKey(listing.repository)}  ${listing.error.message}`)

          return group
        }),
      )

      if (all.reviewingProblem) lines.push(all.reviewingProblem.message)

      return rows(lines, "No pull requests.")
    })
  }),
).pipe(Command.withDescription("List pull requests across followed repositories."))

const queue = Command.make(
  "queue",
  {},
  Effect.fnUntraced(function* () {
    const client = yield* connect
    const queued = yield* first(client.WatchQueue())
    yield* print(queued, (list) =>
      rows(
        list.map(({ pullRequest }) => prLine(pullRequest)),
        "The Queue is empty.",
      ),
    )
  }),
).pipe(Command.withDescription("List pull requests in the Queue."))

const todosCommand = Command.make(
  "todos",
  {},
  Effect.fnUntraced(function* () {
    const client = yield* connect
    const todos = yield* client.ListToDos()
    yield* print(todos, (list) =>
      rows(
        list.map(({ id, title, done }) => `[${done ? "x" : " "}] ${id}  ${title}`),
        "No To-dos.",
      ),
    )
  }),
).pipe(Command.withDescription("List your To-dos."))

const activityLine = ({ activity, occurredAt }: LoggedActivity) => {
  const subject =
    "pullRequest" in activity
      ? `${referenceText(activity.pullRequest.ref)}  ${activity.pullRequest.title}`
      : "toDo" in activity
        ? activity.toDo.title
        : activity.name

  return `${DateTime.formatIso(occurredAt)}  ${activity._tag}  ${subject}`
}

const activity = Command.make(
  "activity",
  {
    limit: Flag.Int("limit").pipe(
      Flag.withSchema(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: ACTIVITY_PAGE_SIZE })),
      ),
      Flag.withDefault(20),
      Flag.withDescription("Number of entries to show (default 20)."),
    ),
  },
  Effect.fnUntraced(function* (flags) {
    const client = yield* connect
    const { activities } = yield* client.ListActivity({ limit: flags.limit })
    yield* print(activities, (list) => rows(list.map(activityLine), "No recent activity."))
  }),
).pipe(Command.withDescription("Show recent activity, newest first."))

export const glass = Command.make("glass").pipe(
  Command.withDescription("Work with Glass on this computer."),
  Command.withSubcommands([
    status,
    inbox,
    Command.make("swarm").pipe(
      Command.withSubcommands([reviewRecruit(true), reviewRecruit(false)]),
    ),
    prs,
    prCommand,
    queue,
    todosCommand,
    activity,
    threadCommand,
  ]),
  Command.withGlobalFlags([json]),
)
