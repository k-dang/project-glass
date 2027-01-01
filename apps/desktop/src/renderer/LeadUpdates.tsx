import {
  CREATE_THREAD_TOOL,
  type DecisionAnswered,
  type Event,
  holdsTurn,
  type PullRequestRef,
  SEND_THREAD_MESSAGE_TOOL,
  type Turn,
  type TurnEnd,
  type TurnPart,
  type Update,
  type UpdatedSubscription,
} from "@glass/contracts"
import { Array as Arr, DateTime, Match, Option, Predicate, Filter } from "effect"
import { Bell, ChevronRight, LoaderCircle } from "lucide-react"
import { callStatus, toolCallsOf } from "./toolCalls"
import { FileLinks } from "./ThreadFiles"
import { ThreadMarkdown, TurnParts } from "./TurnParts"
import { answersIn } from "./decisionAnswer"
import { firstParagraph } from "./firstParagraph"
import { eventText, GAVE_UP_TEXT, subjectText } from "./UpdateMessage"
import { UserMessage } from "./UserMessage"
import { plural } from "./plural"
import { usePullRequestLabel } from "./pullRequestLabel"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult, Atom } from "effect/reactivity"
import { threadsAtom } from "./threadsArea"
import type { ThreadWithLead } from "./Leads"
import { Mark } from "./leadMark"
import { Link } from "@tanstack/react-router"
import { Fragment, type ReactNode } from "react"
import { useHoldScrollPosition } from "@/components/message-scroller"
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible"
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
} from "@/components/ui/trace"

const participantsAtom = Atom.make((get) => {
  const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => [])

  return new Map(threads.map((thread) => [thread.id, thread]))
})

const showsNews = ({ cutOff, subscriptions }: Update) =>
  cutOff !== undefined || subscriptions.length > 0

export function LeadUpdate(
  props: Pick<Update, "subscriptions" | "cutOff"> & {
    compact?: boolean
  },
) {
  const participants = useAtomValue(participantsAtom)

  return (
    <div className="flex flex-col gap-3">
      {!props.compact && (
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Bell aria-hidden className="size-3.5" />
          Automatic turn
          <span className="h-px flex-1 bg-border" />
        </div>
      )}
      <ul aria-label="Update from Glass" className="flex flex-col gap-3 text-sm">
        {props.cutOff && (
          <li className="truncate text-xs text-muted-foreground">
            A Turn was cut off, so Glass woke the Lead to pick it up again
          </li>
        )}
        {props.subscriptions.map((updated) => (
          <Fragment key={updated.subscriptionId}>
            {updated.events.map(({ id, event }) => {
              if (!("threadId" in event && "name" in event))
                return (
                  <li key={id} className="truncate text-xs text-muted-foreground">
                    {subjectText(updated)} · {eventText(event)}
                  </li>
                )

              const { lastMessage } = Predicate.isTagged(event, "ThreadFinished") ? event : {}

              const { reason } = Predicate.isTagged(event, "ThreadFailed") ? event : {}

              const participant = participants.get(event.threadId)

              const link = (
                <Link
                  to="/threads/$threadId"
                  params={{ threadId: event.threadId }}
                  className="font-medium hover:underline"
                >
                  {participant?.name ?? event.name}
                </Link>
              )

              const preview = reason ?? firstParagraph(lastMessage ?? "")

              if (lastMessage || reason)
                return (
                  <li key={id}>
                    <TraceCollapsible className="text-xs text-muted-foreground">
                      <div className="flex items-center gap-1">
                        <span className="max-w-3/5 shrink-0 truncate">{link}</span>
                        <span className="shrink-0">·</span>
                        <TraceCollapsibleTrigger>
                          <span className="shrink-0">{eventText(event)}</span>
                          {preview !== "" && (
                            <span className="truncate transition-[opacity,visibility] duration-150 ease-out group-aria-expanded/trace-collapsible-trigger:invisible group-aria-expanded/trace-collapsible-trigger:opacity-0">
                              · {preview}
                            </span>
                          )}
                        </TraceCollapsibleTrigger>
                      </div>
                      <TraceCollapsibleContent>
                        {lastMessage && (
                          <FileLinks value={null}>
                            <ThreadMarkdown text={lastMessage} leadText />
                          </FileLinks>
                        )}
                        {reason && <p className="whitespace-pre-wrap">{reason}</p>}
                      </TraceCollapsibleContent>
                    </TraceCollapsible>
                  </li>
                )

              return (
                <li key={id} className="truncate text-xs text-muted-foreground">
                  {link} · {eventText(event)}
                  {Predicate.isTagged(event, "ThreadAsked") &&
                    event.questions.map((q) => " · " + q.question)}
                </li>
              )
            })}
            {updated.gaveUp && (
              <li className="truncate text-xs text-muted-foreground">
                {subjectText(updated)} · {GAVE_UP_TEXT}
              </li>
            )}
          </Fragment>
        ))}
      </ul>
    </div>
  )
}

export type Chain = Arr.NonEmptyReadonlyArray<Turn>

type CompletedUpdate = {
  id: string
  sentAt: Turn["sentAt"]
  ended: TurnEnd
  reply: readonly TurnPart[]
}

type ReplyTurn = CompletedUpdate & { context: Update }

type BackgroundTurn = CompletedUpdate & {
  message: string
  context: Update | typeof DecisionAnswered.Type
  parts: readonly TurnPart[]
}

type RunningAnswer = Turn & { context: typeof DecisionAnswered.Type; ended: null }

export type Row =
  | { chain: Chain }
  | { running: RunningAnswer; lead: ThreadWithLead }
  | { reply: ReplyTurn; lead: ThreadWithLead }
  | { background: Arr.NonEmptyArray<BackgroundTurn>; lead: ThreadWithLead }

const isMerge = Predicate.or(
  Predicate.isTagged("ThreadPullRequestMerged"),
  Predicate.isTagged("PullRequestMerged"),
)

const routineEvent = (event: Event) =>
  Predicate.isTagged(event, "ThreadFinished") ||
  isMerge(event) ||
  Predicate.isTagged(event, "MergeConflictCleared")

function splitUpdates(subscriptions: Update["subscriptions"]) {
  const visible: UpdatedSubscription[] = []
  const background: UpdatedSubscription[] = []

  for (const sub of subscriptions) {
    if (sub.gaveUp) {
      visible.push(sub)
      continue
    }

    const [routine, important] = Arr.partition(
      sub.events,
      Filter.fromPredicate(({ event }) => routineEvent(event)),
    )

    if (Arr.isArrayNonEmpty(important)) visible.push({ ...sub, events: important })

    if (Arr.isArrayNonEmpty(routine)) background.push({ ...sub, events: routine })
  }

  return { visible, background }
}

const steeredByUser = (parts: readonly TurnPart[]) =>
  parts.some(
    (part) =>
      Predicate.isTagged(part, "Steer") && !Predicate.isTagged(part.context, "DecisionAnswered"),
  )

export function transcriptRows(
  chains: Chain[],
  lead: ThreadWithLead | null | undefined,
  running: ReadonlySet<string>,
  isShown: (part: TurnPart) => boolean,
): Row[] {
  if (!lead) return chains.map((chain) => ({ chain }))

  const rows: Row[] = []

  const fold = (folded: BackgroundTurn) => {
    const previous = rows.at(-1)

    if (previous && "background" in previous) previous.background.push(folded)
    else rows.push({ background: [folded], lead })
  }

  for (const chain of chains) {
    const [turn] = chain
    const { id, sentAt, message, context, ended, parts } = turn

    if (
      chain.length === 1 &&
      Predicate.isTagged(context, "DecisionAnswered") &&
      !steeredByUser(parts)
    ) {
      if (ended === null && !parts.some(holdsTurn))
        rows.push({
          running: {
            ...turn,
            context,
            ended,
            parts: parts.filter((part) => !Predicate.isTagged(part, "Text")),
          },
          lead,
        })
      else if (ended !== null && Predicate.isTagged(ended.ending, "Done"))
        fold({ id, sentAt, ended, message, context, parts, reply: [] })
      else rows.push({ chain })

      continue
    }

    if (
      chain.length !== 1 ||
      !Predicate.isTagged(context, "Update") ||
      ended === null ||
      !Predicate.isTagged(ended.ending, "Done") ||
      !parts.every(
        (part) =>
          Predicate.isTagged(part, "Thinking") ||
          Predicate.isTagged(part, "Text") ||
          (Predicate.isTagged(part, "ToolCall") && callStatus(part, running) === "done"),
      )
    ) {
      rows.push({ chain })
      continue
    }

    const { visible, background } = splitUpdates(context.subscriptions)

    const onlyAcknowledgesMerge =
      background.length > 0 &&
      context.subscriptions.every(({ events }) => events.every(({ event }) => isMerge(event))) &&
      !parts.some((part) => Predicate.isTagged(part, "ToolCall"))

    const update = {
      id,
      sentAt,
      ended,
      reply: parts.filter((part) =>
        Predicate.isTagged(part, "Text") ? part.text.trim().length > 0 : isShown(part),
      ),
    }

    const news = {
      ...context,
      subscriptions:
        visible.length > 0 && update.reply.length === 0 ? context.subscriptions : visible,
    }

    if (showsNews(news) || (update.reply.length > 0 && !onlyAcknowledgesMerge)) {
      rows.push({ reply: { ...update, context: news }, lead })
      continue
    }

    fold({ ...update, message, context, parts })
  }

  return rows
}

export function LeadName({ lead }: { lead: ThreadWithLead }) {
  return (
    <div className="flex items-center gap-2 text-sm font-medium">
      <Mark lead={lead.lead} className="size-5" />
      {lead.name}
    </div>
  )
}

export function LeadReply({ turn, lead }: { turn: ReplyTurn; lead: ThreadWithLead }) {
  const { reply } = turn

  return (
    <div className="flex flex-col gap-2">
      {reply.length > 0 && (
        <>
          <LeadName lead={lead} />
          <TurnParts parts={reply} />
        </>
      )}
      {showsNews(turn.context) && <LeadUpdate {...turn.context} compact />}
    </div>
  )
}

const leadDid = (parts: ReadonlyArray<TurnPart>) => {
  const called = (name: string) =>
    toolCallsOf(parts).some((call) => call.name === name && call.status === "done")

  if (called(SEND_THREAD_MESSAGE_TOOL)) return "passed it on"

  if (called(CREATE_THREAD_TOOL)) return "started a Thread"

  return parts.some((part) => Predicate.isTagged(part, "Text") && part.text.trim() !== "")
    ? "replied"
    : null
}

function backgroundTitle(
  turns: ReadonlyArray<BackgroundTurn>,
  label: (ref: PullRequestRef) => string,
) {
  const merges = turns.flatMap(({ context }) =>
    Predicate.isTagged(context, "Update")
      ? context.subscriptions.flatMap(({ events }) =>
          events.flatMap(({ event }) =>
            isMerge(event) ? [`${label(event.pullRequest)} merged`] : [],
          ),
        )
      : [],
  )

  return [plural(turns.length, "background update"), ...new Set(merges)].join(" · ")
}

function LeadFold(props: { title: ReactNode; className?: string; children: ReactNode }) {
  const holdScrollPosition = useHoldScrollPosition()

  return (
    <Collapsible className={props.className} onOpenChange={holdScrollPosition}>
      <CollapsibleTrigger className="group flex max-w-full items-center gap-1 text-left text-xs text-muted-foreground hover:text-foreground">
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 transition-transform duration-150 ease-out group-data-open:rotate-90 motion-reduce:transition-none"
        />
        {props.title}
      </CollapsibleTrigger>
      <CollapsibleContent className="relative h-auto [interpolate-size:allow-keywords] overflow-hidden transition-[height,opacity] duration-150 ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 motion-safe:data-starting-style:h-0 motion-safe:data-ending-style:h-0">
        <div className="flex flex-col gap-3 pt-3">{props.children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function BackgroundUpdates({
  lead,
  turns,
}: {
  lead: ThreadWithLead
  turns: ReadonlyArray<BackgroundTurn>
}) {
  const label = usePullRequestLabel(lead.id)

  return (
    <LeadFold className="border-t pt-3" title={backgroundTitle(turns, label)}>
      {turns.map((turn) => (
        <BackgroundUpdate key={turn.id} turn={turn} lead={lead} />
      ))}
    </LeadFold>
  )
}

export const answeredText = (
  { asked, isPlan, answer }: typeof DecisionAnswered.Type,
  message: string,
) =>
  answer === undefined
    ? `${isPlan ? "You approved the plan" : "You answered"}: ${answersIn(message)}`
    : `${asked} → ${answer}`

export function BackgroundUpdate({
  turn,
  lead,
}: {
  turn: BackgroundTurn | RunningAnswer
  lead: ThreadWithLead
}) {
  const { context, ended, message, parts } = turn
  const participants = useAtomValue(participantsAtom)
  const at = DateTime.toDateUtc(turn.sentAt)
  const did = leadDid(parts)

  const updatedText = (updated: UpdatedSubscription) => {
    const { subject, events } = updated

    const name = Predicate.isTagged(subject, "Thread")
      ? participants.get(subject.threadId)?.name
      : undefined

    const news = new Set(events.map(({ event }) => eventText(event)))

    return `${name ?? subjectText(updated)} ${[...news].join(", ")}`
  }

  const whatHappened = Match.valueTags(context, {
    Update: ({ subscriptions }) =>
      subscriptions.map(updatedText).join(" · ") || "Update from Glass",
    DecisionAnswered: (answered) => answeredText(answered, message),
  })

  return (
    <LeadFold
      title={
        <>
          {ended === null && (
            <>
              <LoaderCircle
                aria-hidden
                className="mr-1 size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
              />
              <span className="sr-only">Working</span>
            </>
          )}
          <time
            dateTime={at.toISOString()}
            title={at.toLocaleString()}
            className="mr-1 shrink-0 tabular-nums"
          >
            {at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
          </time>
          <span className="truncate">
            {did === null ? whatHappened : `${whatHappened} · ${lead.name} ${did}`}
          </span>
        </>
      }
    >
      {Predicate.isTagged(context, "Update") ? (
        <LeadUpdate {...context} compact />
      ) : (
        <UserMessage message={message} images={[]} />
      )}
      <TurnParts parts={parts} />
    </LeadFold>
  )
}
