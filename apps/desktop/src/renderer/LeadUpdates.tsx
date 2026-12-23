import {
  type Event,
  type PullRequestRef,
  type Turn,
  type TurnEnd,
  type TurnPart,
  type Update,
  type UpdatedSubscription,
} from "@glass/contracts"
import { Array as Arr, Option, Predicate, Filter } from "effect"
import { Bell, ChevronRight } from "lucide-react"
import type { ReactNode } from "react"
import { callStatus } from "./toolCalls"
import { TurnParts } from "./TurnParts"
import { eventText, subjectText } from "./UpdateMessage"
import { elapsed } from "./turnDuration"
import { plural } from "./plural"
import { usePullRequestLabel } from "./pullRequestLabel"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult, Atom } from "effect/reactivity"
import { threadsAtom } from "./threadsArea"
import type { LeadThread } from "./Leads"
import { Mark } from "./leadMark"
import { Link } from "@tanstack/react-router"
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible"
import { ReportSummary } from "./Report"

const participantsAtom = Atom.make((get) => {
  const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => [])

  return new Map(threads.map((thread) => [thread.id, thread]))
})

const showsNews = ({ cutOff, mergeReviews, subscriptions }: Update) =>
  cutOff !== undefined || mergeReviews !== undefined || subscriptions.length > 0

export function LeadUpdate(
  props: Pick<Update, "subscriptions" | "mergeReviews" | "cutOff"> & {
    leadId: string
    compact?: boolean
  },
) {
  const label = usePullRequestLabel(props.leadId)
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
          <li className="text-xs text-muted-foreground">
            A Turn was cut off, so Glass woke the Lead to pick it up again
          </li>
        )}
        {props.mergeReviews?.map(({ number, pullRequest, closed }) => (
          <li key={`review-${number}`} className="text-xs text-muted-foreground">
            <Link
              to="/reviews/$owner/$repo/$number"
              params={pullRequest}
              className="font-medium hover:underline"
            >
              {label(pullRequest)}
            </Link>{" "}
            {closed ? "closed" : "changed"} · Issue {number} returned to the Lead for review
          </li>
        ))}
        {props.subscriptions.flatMap((updated) =>
          updated.events.map(({ id, event }) => {
            if (!("threadId" in event && "name" in event))
              return (
                <li key={id} className="text-xs text-muted-foreground">
                  {subjectText(updated)} · {eventText(event)}
                </li>
              )
            const report = Predicate.isTagged(event, "ThreadFinished") ? event.report : undefined

            const participant = participants.get(event.threadId)

            const link = (
              <Link
                to="/threads/$threadId"
                params={{ threadId: event.threadId }}
                className="font-medium break-words hover:underline"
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

            if (report)
              return (
                <li key={id}>
                  <Collapsible>
                    <CollapsibleTrigger
                      className={`group flex items-center gap-1 text-left text-xs hover:underline ${Predicate.isTagged(report, "Written") ? "text-info" : "text-modified"}`}
                    >
                      <ChevronRight
                        aria-hidden
                        className="size-3.5 shrink-0 group-data-open:rotate-90"
                      />
                      {Predicate.isTagged(report, "Written") ? "Report" : "No Report"} ·{" "}
                      {participant?.name ?? event.name}
                      {participant?.issue != null && " · Issue " + participant.issue}
                      {Predicate.isTagged(report, "Written") && report.outdated && (
                        <span className="text-modified"> · Outdated</span>
                      )}
                    </CollapsibleTrigger>
                    <CollapsibleContent className="mt-2 flex flex-col gap-2 border-l-2 border-info/40 pl-3">
                      {link}
                      <ReportSummary report={report} />
                    </CollapsibleContent>
                  </Collapsible>
                </li>
              )

            return (
              <li key={id} className="text-xs text-muted-foreground">
                {link} · {eventText(event)}
                {Predicate.isTagged(event, "ThreadAsked") &&
                  event.questions.map((q) => " · " + q.question)}
                {Predicate.isTagged(event, "ThreadFailed") && " · " + event.reason}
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
  context: Update
  background: UpdatedSubscription[]
  sentAt: Turn["sentAt"]
  ended: TurnEnd
  reply: readonly TurnPart[]
  steps: readonly TurnPart[]
}

type Row =
  | { chain: Chain }
  | { reply: CompletedUpdate; lead: LeadThread }
  | { background: Arr.NonEmptyArray<CompletedUpdate>; lead: LeadThread }

const isMerge = Predicate.or(
  Predicate.isTagged("ThreadPullRequestMerged"),
  Predicate.isTagged("PullRequestMerged"),
)

const routineEvent = (event: Event) =>
  (Predicate.isTagged(event, "ThreadFinished") && !event.report) ||
  isMerge(event) ||
  Predicate.isTagged(event, "ChecksPassed") ||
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
      context.subscriptions.every(({ events }) => events.every(({ event }) => isMerge(event))) &&
      !parts.some((part) => Predicate.isTagged(part, "ToolCall"))

    const update = {
      id: turn.id,
      context: { ...context, subscriptions: visible },
      background,
      sentAt: turn.sentAt,
      ended,
      reply: reply.filter(
        (part) => !Predicate.isTagged(part, "Text") || part.text.trim().length > 0,
      ),
      steps,
    }

    if (
      showsNews(update.context) ||
      !background.length ||
      (!onlyAcknowledgesMerge && (!ended.ending.quiet || update.reply.length))
    ) {
      rows.push({ reply: update, lead })
      continue
    }

    const folded = { ...update, steps: [...steps, ...update.reply] }
    const previous = rows.at(-1)

    if (previous && "background" in previous) previous.background.push(folded)
    else rows.push({ background: [folded], lead })
  }

  return rows
}

export function LeadName({ lead }: { lead: LeadThread }) {
  return (
    <div className="flex items-center gap-2 text-sm font-medium">
      <Mark mark={lead.lead.mark} className="size-5" />
      {lead.name}
    </div>
  )
}

export function LeadReply({ turn, lead }: { turn: CompletedUpdate; lead: LeadThread }) {
  const { reply, steps } = turn

  return (
    <div className="flex flex-col gap-2">
      {reply.length > 0 && (
        <>
          <LeadName lead={lead} />
          <TurnParts parts={reply} />
        </>
      )}
      {showsNews(turn.context) && <LeadUpdate {...turn.context} leadId={lead.id} compact />}
      {(steps.length > 0 || turn.background.length > 0) && (
        <BackgroundUpdates
          leadId={lead.id}
          turns={[turn]}
          duration={elapsed(turn.sentAt, turn.ended)}
        />
      )}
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

export function BackgroundUpdates({
  leadId,
  turns,
  duration,
}: {
  leadId: string
  turns: CompletedUpdate[]
  duration?: ReactNode
}) {
  const events = turns.flatMap((turn) => turn.background)
  const label = usePullRequestLabel(leadId)

  return (
    <Collapsible className={duration ? "" : "border-t pt-3"}>
      <CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ChevronRight aria-hidden className="size-3.5 group-data-open:rotate-90" />
        {events.length ? backgroundTitle(events, label) : "Turn details"}
        {duration && <> · {duration}</>}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3 pt-3">
        {turns.map((turn) => (
          <div key={turn.id}>
            {turn.background.length > 0 && (
              <LeadUpdate leadId={leadId} subscriptions={turn.background} compact />
            )}
            <TurnParts parts={turn.steps} />
          </div>
        ))}
      </CollapsibleContent>
    </Collapsible>
  )
}
