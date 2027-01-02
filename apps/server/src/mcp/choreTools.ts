import { MessageText, PullRequestRef, ReviewQueueAddition, ToDo, ToDoTitle } from "@glass/contracts"
import { Context, Effect, Predicate, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { ReviewQueue } from "../ReviewQueue"
import { Threads } from "../Threads"
import { ThreadStandings } from "../ThreadStandings"
import { ToDos } from "../ToDos"
import { acting, callingLead, explained, GlassToolFailure } from "./glassTools"
import { asGlobalChat } from "./globalChatCaller"
import { McpCaller } from "./McpCredentials"
import { forLeadsAndTheGlobalChat, forTheGlobalChat } from "./toolAudience"

const actingForTheGlobalChat = acting.pipe(Context.merge(forTheGlobalChat))

const toDoId = Schema.Int.annotate({ description: "The To-do's id, from list_to_dos." })

const threadId = Schema.String.annotate({ description: "The Thread's id, from list_threads." })

const AddToDo = Tool.make("add_to_do", {
  description: "Adds a To-do to the user's list.",
  parameters: Schema.Struct({
    title: ToDoTitle,
    notes: Schema.String.annotate({ description: "Its notes, or an empty string for none." }),
  }),
  success: Schema.Struct({ id: Schema.Int }),
  failure: GlassToolFailure,
}).annotateMerge(actingForTheGlobalChat)

const EditToDo = Tool.make("edit_to_do", {
  description:
    "Replaces a To-do's title and notes, leaving its images. Pass both whole, as list_to_dos returns them with your change made.",
  parameters: Schema.Struct({ id: toDoId, title: ToDoTitle, notes: Schema.String }),
  success: Schema.Struct({ toDo: ToDo }),
  failure: GlassToolFailure,
}).annotateMerge(actingForTheGlobalChat)

const SetToDoDone = Tool.make("set_to_do_done", {
  description: "Marks a To-do done, or not done.",
  parameters: Schema.Struct({ id: toDoId, done: Schema.Boolean }),
  success: Schema.Struct({ toDo: ToDo }),
  failure: GlassToolFailure,
}).annotateMerge(actingForTheGlobalChat)

const AddToReviewQueue = Tool.make("add_to_review_queue", {
  description:
    "Adds PRs to the end of the user's Review queue, in the order given. Glass also starts a Tour or an Agent review for each open one if the user turned that on for the Review queue.",
  parameters: Schema.Struct({ pullRequests: Schema.NonEmptyArray(PullRequestRef) }),
  success: ReviewQueueAddition,
  failure: GlassToolFailure,
}).annotateMerge(actingForTheGlobalChat)

const RemoveFromReviewQueue = Tool.make("remove_from_review_queue", {
  description:
    "Takes a PR out of the user's Review queue, and stops any Tour or Agent review being written for it. The PR itself doesn't change.",
  parameters: Schema.Struct({ pullRequest: PullRequestRef }),
  success: Schema.Struct({
    removed: Schema.Boolean.annotate({
      description: "False when the PR wasn't in the Review queue.",
    }),
  }),
  failure: GlassToolFailure,
}).annotateMerge(actingForTheGlobalChat)

const RenameThread = Tool.make("rename_thread", {
  description: "Renames a Thread, leaving its branch as it is.",
  parameters: Schema.Struct({ threadId, name: MessageText }),
  success: Schema.Struct({ name: Schema.String }),
  failure: GlassToolFailure,
}).annotateMerge(actingForTheGlobalChat)

const SettleThread = Tool.make("settle_thread", {
  description:
    "Settles a Thread, moving it out of the Threads still going. This stops its running Turn and background tasks and ends its Subscriptions, so if it is working, first make sure the user wants that. Its branch and transcript stay, and a new message brings it back. A Lead settles only Threads it started. Settling a Lead also settles every Thread it started and ends its Schedules, so ask first if any of them is working or it has a Schedule. Its Notes stay.",
  parameters: Schema.Struct({ threadId }),
  success: Schema.Struct({ settled: Schema.Boolean }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forLeadsAndTheGlobalChat)))

const BringBackThread = Tool.make("bring_back_thread", {
  description:
    "Brings a Settled Thread back among the Threads still going. It starts no Turn and restores no Subscriptions. Bringing back a Lead leaves the Threads it started Settled.",
  parameters: Schema.Struct({ threadId }),
  success: Schema.Struct({ settled: Schema.Boolean }),
  failure: GlassToolFailure,
}).annotateMerge(actingForTheGlobalChat)

const onlyLeadsSettle = new GlassToolFailure({
  message:
    "You didn't start that Thread as a Lead, so you can't settle it. Only the user, or the Lead that started it, can.",
})

export const ChoreTools = Toolkit.make(
  AddToDo,
  EditToDo,
  SetToDoDone,
  AddToReviewQueue,
  RemoveFromReviewQueue,
  RenameThread,
  SettleThread,
  BringBackThread,
)

export const ChoreToolHandlers = ChoreTools.toLayer(
  Effect.gen(function* () {
    const toDos = yield* ToDos
    const queue = yield* ReviewQueue
    const threads = yield* Threads
    const standings = yield* ThreadStandings

    const toDoNow = Effect.fnUntraced(function* (id: number) {
      const listed = yield* toDos.list().pipe(Effect.mapError(explained))
      const toDo = listed.find((found) => found.id === id)

      if (toDo === undefined)
        return yield* new GlassToolFailure({
          message: "There's no To-do with that id. list_to_dos names the To-dos there are.",
        })

      return { toDo }
    })

    return ChoreTools.of({
      add_to_do: ({ title, notes }) =>
        asGlobalChat(toDos.add(title, notes, [])).pipe(Effect.map(({ id }) => ({ id }))),
      edit_to_do: ({ id, title, notes }) =>
        asGlobalChat(toDos.edit(id, title, notes)).pipe(Effect.andThen(toDoNow(id))),
      set_to_do_done: ({ id, done }) =>
        asGlobalChat(toDos.setDone(id, done)).pipe(Effect.andThen(toDoNow(id))),
      add_to_review_queue: ({ pullRequests }) => asGlobalChat(queue.add(pullRequests)),
      remove_from_review_queue: ({ pullRequest }) =>
        asGlobalChat(queue.remove(pullRequest)).pipe(
          Effect.map((removed) => ({ removed: removed !== null })),
        ),
      rename_thread: ({ threadId: id, name }) =>
        asGlobalChat(threads.rename(id, name)).pipe(Effect.as({ name })),
      settle_thread: ({ threadId: id }) =>
        Effect.gen(function* () {
          const settling = Predicate.isTagged(yield* McpCaller.current, "GlobalChat")
            ? standings.settle(id)
            : threads.settleFrom(yield* callingLead(threads, onlyLeadsSettle), id)

          yield* settling.pipe(Effect.mapError(explained))

          return { settled: true }
        }),
      bring_back_thread: ({ threadId: id }) =>
        asGlobalChat(threads.bringBack(id)).pipe(Effect.as({ settled: false })),
    })
  }),
)
