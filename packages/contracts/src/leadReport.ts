import { type Array as Arr, Data, Predicate } from "effect"
import type { DecisionAnswered, QueuedContext, Turn, TurnPart } from "./thread"
import type { Update } from "./update"
import { shownVisualizationOf } from "./visualization"

type Told = Pick<Turn, "id" | "context" | "ended" | "parts">

const typedByUser = (context: typeof QueuedContext.Type | null) =>
  context === null ||
  Predicate.isTagged(context, "PullRequest") ||
  Predicate.isTagged(context, "Thread")

const steeredByUser = ({ parts }: Told) =>
  parts.some((part) => Predicate.isTagged(part, "Steer") && typedByUser(part.context))

const givesBackUserMessage = ({ cutOff }: Update) =>
  cutOff !== undefined && cutOff.messages.some(({ sender }) => sender === null)

export const isMerge = Predicate.or(
  Predicate.isTagged("ThreadPullRequestMerged"),
  Predicate.isTagged("PullRequestMerged"),
)

const tellsOnlyOfMerges = ({ cutOff, subscriptions }: Update) =>
  cutOff === undefined &&
  subscriptions.length > 0 &&
  subscriptions.every(({ events }) => events.every(({ event }) => isMerge(event)))

export const isReply = (part: TurnPart) =>
  Predicate.isTagged(part, "Text") ||
  (Predicate.isTagged(part, "ToolCall") && shownVisualizationOf(part) !== null)

export const isWritten = (part: TurnPart) =>
  Predicate.isTagged(part, "Text") && part.text.trim() !== ""

const saysSomething = (part: TurnPart) =>
  Predicate.isTagged(part, "Text") ? isWritten(part) : isReply(part)

export type LeadRecord = Data.TaggedEnum<{
  Update: { readonly update: Update; readonly reports: ReadonlyArray<Told> }
  DecisionAnswered: { readonly answered: typeof DecisionAnswered.Type }
}>

export const LeadRecord = Data.taggedEnum<LeadRecord>()

export const recordOf = (chain: Arr.NonEmptyReadonlyArray<Told>): LeadRecord | null => {
  const [{ context }] = chain

  if (chain.some(steeredByUser)) return null

  if (Predicate.isTagged(context, "DecisionAnswered"))
    return LeadRecord.DecisionAnswered({ answered: context })

  if (!Predicate.isTagged(context, "Update") || givesBackUserMessage(context)) return null

  const acted = (turn: Told) =>
    !tellsOnlyOfMerges(context) || turn.parts.some(Predicate.isTagged("ToolCall"))

  return LeadRecord.Update({
    update: context,
    reports: chain.filter(
      (turn) =>
        Predicate.isTagged(turn.ended?.ending, "Done") &&
        turn.parts.some(saysSomething) &&
        acted(turn),
    ),
  })
}
