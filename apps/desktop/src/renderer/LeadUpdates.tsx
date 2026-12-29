import {
  emptyTranscript,
  type Event,
  type PullRequestRef,
  type Turn,
  type TurnEnd,
  type TurnPart,
  type Update,
  type UpdatedSubscription,
} from "@glass/contracts"
import { Array as Arr, Equal, Option, Predicate, Filter } from "effect"
import { Bell, ChevronRight } from "lucide-react"
import { callStatus } from "./toolCalls"
import { FileLinks } from "./ThreadFiles"
import { ThreadMarkdown, TurnParts } from "./TurnParts"
import { firstParagraph } from "./firstParagraph"
import { eventText, subjectText } from "./UpdateMessage"
import { plural } from "./plural"
import { usePullRequestLabel } from "./pullRequestLabel"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult, Atom } from "effect/reactivity"
import { useActiveTranscriptAtom, useThreadAtoms } from "./thread"
import { threadsAtom, type TranscriptResult } from "./threadsArea"
import type { LeadThread } from "./Leads"
import { Mark } from "./leadMark"
import { Link } from "@tanstack/react-router"
import { useHoldScrollPosition } from "@/components/message-scroller"
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible"
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
} from "@/components/ui/trace"
import { cardsCouldWakeSandbox, HighlightCards } from "./HighlightCards"
import { ReportSummary } from "./Report"
import { ResultCard } from "./Results"

const participantsAtom = Atom.make((get) => {
  const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => [])

  return new Map(threads.map((thread) => [thread.id, thread]))
})

const reportsIn = ({ context }: Turn) =>
  Predicate.isTagged(context, "Update")
    ? context.subscriptions.flatMap(({ events }) =>
        events.flatMap(({ id, event }) =>
          Predicate.isTagged(event, "ThreadFinished") && event.report
            ? [[event.threadId, id] as const]
            : [],
        ),
      )
    : []

const latestReportsAtom = Atom.family((transcript: Atom.Atom<TranscriptResult>) =>
  Atom.map(transcript, (result): ReadonlySet<number> => {
    const { turns } = Option.getOrElse(AsyncResult.value(result), () => emptyTranscript)

    return new Set(new Map(turns.flatMap(reportsIn)).values())
  }).pipe(Atom.withEquality(Equal.equals)),
)

const showsNews = ({ cutOff, subscriptions }: Update) =>
  cutOff !== undefined || subscriptions.length > 0

export function LeadUpdate(
  props: Pick<Update, "subscriptions" | "cutOff"> & {
    compact?: boolean
  },
) {
  const participants = useAtomValue(participantsAtom)
  const latestReports = useAtomValue(latestReportsAtom(useActiveTranscriptAtom(useThreadAtoms())))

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
        {props.subscriptions.flatMap((updated) =>
          updated.events.map(({ id, event }) => {
            if (!("threadId" in event && "name" in event))
              return (
                <li key={id} className="truncate text-xs text-muted-foreground">
                  {subjectText(updated)} · {eventText(event)}
                </li>
              )
            const { report, lastMessage } = Predicate.isTagged(event, "ThreadFinished") ? event : {}
            const { reason } = Predicate.isTagged(event, "ThreadFailed") ? event : {}

            const participant = participants.get(event.threadId)

            const link = (
              <Link
                to="/threads/$threadId"
                params={{ threadId: event.threadId }}
                className="font-medium hover:underline"
              >
                {participant?.name ?? event.name}
                {participant?.issue != null && (
                  <span className="font-normal text-muted-foreground">
                    {" "}
                    · Issue {participant.issue}
                  </span>
                )}
              </Link>
            )

            const preview = reason ?? firstParagraph(lastMessage ?? "")

            const said = (lastMessage || reason) && (
              <TraceCollapsible className="text-xs text-muted-foreground">
                <div className="flex items-center gap-1">
                  <span className="max-w-3/5 shrink-0 truncate">{link}</span>
                  <span className="shrink-0">·</span>
                  <TraceCollapsibleTrigger>
                    <span className="shrink-0">{eventText(event)}</span>
                    {preview !== "" && (
                      <span className="truncate group-aria-expanded/trace-collapsible-trigger:hidden">
                        · {preview}
                      </span>
                    )}
                  </TraceCollapsibleTrigger>
                </div>
                <TraceCollapsibleContent>
                  {lastMessage ? (
                    <FileLinks value={null}>
                      <ThreadMarkdown text={lastMessage} leadText />
                    </FileLinks>
                  ) : (
                    <p className="whitespace-pre-wrap">{reason}</p>
                  )}
                </TraceCollapsibleContent>
              </TraceCollapsible>
            )

            if (report)
              return (
                <li key={id} className="flex flex-col gap-2">
                  {said}
                  {participant === undefined ? (
                    <div className="flex flex-col gap-2 rounded-lg border bg-card p-3">
                      <span className="text-xs text-muted-foreground">
                        {event.name} · {eventText(event)}
                      </span>
                      <ReportSummary report={report} />
                    </div>
                  ) : (
                    <ResultCard thread={participant} report={report} />
                  )}
                  {participant !== undefined &&
                    latestReports.has(id) &&
                    !cardsCouldWakeSandbox(participant) && <HighlightCards thread={participant} />}
                </li>
              )

            if (said) return <li key={id}>{said}</li>

            return (
              <li key={id} className="truncate text-xs text-muted-foreground">
                {link} · {eventText(event)}
                {Predicate.isTagged(event, "ThreadAsked") &&
                  event.questions.map((q) => " · " + q.question)}
              </li>
            )
          }),
        )}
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
  background: UpdatedSubscription[]
  steps: readonly TurnPart[]
}

export type Row =
  | { chain: Chain }
  | { reply: ReplyTurn; lead: LeadThread }
  | { background: Arr.NonEmptyArray<BackgroundTurn>; lead: LeadThread }

const isMerge = Predicate.or(
  Predicate.isTagged("ThreadPullRequestMerged"),
  Predicate.isTagged("PullRequestMerged"),
)

const routineEvent = (event: Event) =>
  (Predicate.isTagged(event, "ThreadFinished") &&
    (event.askedByUser || (!event.report && !event.lastMessage))) ||
  isMerge(event) ||
  Predicate.isTagged(event, "MergeConflictCleared")

function splitUpdates(subscriptions: Update["subscriptions"]) {
  const visible: UpdatedSubscription[] = []
  const background: UpdatedSubscription[] = []

  for (const sub of subscriptions) {
    const [routine, important] = Arr.partition(
      sub.events,
      Filter.fromPredicate(({ event }) => routineEvent(event)),
    )

    if (Arr.isArrayNonEmpty(important)) visible.push({ ...sub, events: important })

    if (Arr.isArrayNonEmpty(routine)) background.push({ ...sub, events: routine })
  }

  return { visible, background }
}

export function transcriptRows(
  chains: Chain[],
  lead: LeadThread | null | undefined,
  running: ReadonlySet<string>,
  isShown: (part: TurnPart) => boolean,
) {
  const rows: Row[] = []

  for (const chain of chains) {
    const [turn] = chain
    const { context, ended, parts } = turn

    if (
      !lead ||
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

    const [reply, steps] = Arr.partition(
      parts,
      Filter.fromPredicate((part) => Predicate.isTagged(part, "Text") || isShown(part)),
    )

    const { visible, background } = splitUpdates(context.subscriptions)

    const onlyAcknowledgesMerge =
      background.length > 0 &&
      context.subscriptions.every(({ events }) => events.every(({ event }) => isMerge(event))) &&
      !parts.some((part) => Predicate.isTagged(part, "ToolCall"))

    const news = { ...context, subscriptions: visible }

    const update = {
      id: turn.id,
      sentAt: turn.sentAt,
      ended,
      reply: reply.filter(
        (part) => !Predicate.isTagged(part, "Text") || part.text.trim().length > 0,
      ),
    }

    if (showsNews(news) || (update.reply.length > 0 && !onlyAcknowledgesMerge)) {
      rows.push({ reply: { ...update, context: news }, lead })
      continue
    }

    const folded = { ...update, background, steps: [...steps, ...update.reply] }
    const previous = rows.at(-1)

    if (previous && "background" in previous) previous.background.push(folded)
    else rows.push({ background: [folded], lead })
  }

  return rows
}

export function LeadName({ lead }: { lead: LeadThread }) {
  return (
    <div className="flex items-center gap-2 text-sm font-medium">
      <Mark lead={lead.lead} className="size-5" />
      {lead.name}
    </div>
  )
}

export function LeadReply({ turn, lead }: { turn: ReplyTurn; lead: LeadThread }) {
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

function backgroundTitle(
  subscriptions: UpdatedSubscription[],
  label: (ref: PullRequestRef) => string,
) {
  const merges = subscriptions.flatMap((sub) =>
    sub.events.flatMap(({ event }) =>
      isMerge(event) ? [`${label(event.pullRequest)} merged`] : [],
    ),
  )

  const count = subscriptions.reduce((total, sub) => total + sub.events.length, 0)

  return [plural(count, "background update"), ...new Set(merges)].join(" · ")
}

export function BackgroundUpdates({ leadId, turns }: { leadId: string; turns: BackgroundTurn[] }) {
  const events = turns.flatMap((turn) => turn.background)
  const label = usePullRequestLabel(leadId)
  const holdScrollPosition = useHoldScrollPosition()

  return (
    <Collapsible className="border-t pt-3" onOpenChange={holdScrollPosition}>
      <CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ChevronRight
          aria-hidden
          className="size-3.5 transition-transform duration-150 ease-out group-data-open:rotate-90 motion-reduce:transition-none"
        />
        {events.length > 0 ? backgroundTitle(events, label) : "Background updates"}
      </CollapsibleTrigger>
      <CollapsibleContent className="h-auto [interpolate-size:allow-keywords] overflow-hidden transition-[height,opacity] duration-150 ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 motion-safe:data-starting-style:h-0 motion-safe:data-ending-style:h-0">
        <div className="flex flex-col gap-3 pt-3">
          {turns.map((turn) => (
            <div key={turn.id}>
              {turn.background.length > 0 && <LeadUpdate subscriptions={turn.background} compact />}
              <TurnParts parts={turn.steps} />
            </div>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
