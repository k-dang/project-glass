import { type Array as Arr, Predicate } from "effect"
import type { DecisionAnswered, QueuedContext, Turn, TurnPart } from "./thread"
import type { Update } from "./update"
import { shownVisualizationOf } from "./visualization"

type TurnContent = Pick<Turn, "context" | "ended" | "parts">

const typedByUser = (context: typeof QueuedContext.Type | null) =>
  context === null ||
  Predicate.isTagged(context, "PullRequest") ||
  Predicate.isTagged(context, "Thread")

const steeredByUser = ({ parts }: TurnContent) =>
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

const wroteReply = ({ parts }: TurnContent) =>
  parts.some((part) => Predicate.isTagged(part, "Text") && part.text.trim() !== "")

export interface LeadRecord<Told extends TurnContent> {
  readonly context: Update | typeof DecisionAnswered.Type
  readonly reports: ReadonlyArray<Told>
}

export const recordOf = <Told extends TurnContent>(
  chain: Arr.NonEmptyReadonlyArray<Told>,
): LeadRecord<Told> | null => {
  const [{ context }] = chain

  if (chain.some(steeredByUser)) return null

  if (Predicate.isTagged(context, "DecisionAnswered")) return { context, reports: [] }

  if (!Predicate.isTagged(context, "Update") || givesBackUserMessage(context)) return null

  const acted = (turn: Told) =>
    !tellsOnlyOfMerges(context) || turn.parts.some(Predicate.isTagged("ToolCall"))

  return {
    context,
    reports: chain.filter(
      (turn) => Predicate.isTagged(turn.ended?.ending, "Done") && wroteReply(turn) && acted(turn),
    ),
  }
}
