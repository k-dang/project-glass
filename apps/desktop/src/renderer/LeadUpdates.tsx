import {
  type Event,
  type LeadRecord,
  type NeedsYouReport,
  type Turn,
  type TurnEnd,
  type TurnPart,
  type Update,
  type UpdatedSubscription,
  isMerge,
  isReply,
  recordOf,
} from "@glass/contracts"
import { Array as Arr, Option, Predicate } from "effect"
import { Bell } from "lucide-react"
import { callStatus } from "./toolCalls"
import { FileLinks } from "./ThreadFiles"
import { ThreadMarkdown, TurnParts } from "./TurnParts"
import { firstParagraph } from "./firstParagraph"
import { eventsText, eventText, GAVE_UP_TEXT, subjectText } from "./UpdateMessage"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult, Atom } from "effect/reactivity"
import { threadsAtom } from "./threadsArea"
import type { ThreadWithLead } from "./Leads"
import { Mark } from "./leadMark"
import { Link } from "@tanstack/react-router"
import { Fragment } from "react"
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
} from "@/components/ui/trace"

const participantsAtom = Atom.make((get) => {
  const threads = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => [])

  return new Map(threads.map((thread) => [thread.id, thread]))
})

const useSubjectText = () => {
  const participants = useAtomValue(participantsAtom)

  return (updated: UpdatedSubscription) =>
    (Predicate.isTagged(updated.subject, "Thread")
      ? participants.get(updated.subject.threadId)?.name
      : undefined) ?? subjectText(updated)
}

export const useReportTitle = () => {
  const subjectOf = useSubjectText()

  return ({ update: { subscriptions } }: NeedsYouReport) =>
    [...new Set(subscriptions.map(subjectOf))].join(", ") || "Report"
}

export const useUpdateText = () => {
  const subjectOf = useSubjectText()

  return ({ subscriptions, cutOff }: Update) =>
    [
      ...(cutOff === undefined ? [] : ["A Turn was cut off"]),
      ...subscriptions.map((updated) => `${subjectOf(updated)} ${eventsText(updated)}`),
    ].join(" · ") || "Update from Glass"
}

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
                            <span className="truncate group-aria-expanded/trace-collapsible-trigger:hidden">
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

type Completed = {
  id: string
  sentAt: Turn["sentAt"]
  ended: TurnEnd
}

type ReplyTurn = Completed & { reply: readonly TurnPart[]; context: Update }

export type FoldedRecord = Completed & LeadRecord<Turn> & { chain: Chain }

export type Row =
  | { chain: Chain }
  | { reply: ReplyTurn; lead: ThreadWithLead }
  | { background: Arr.NonEmptyArray<FoldedRecord>; lead: ThreadWithLead }

const routineEvent = (event: Event) =>
  Predicate.isTagged(event, "ThreadFinished") ||
  isMerge(event) ||
  Predicate.isTagged(event, "MergeConflictCleared")

const importantNews = (subscriptions: Update["subscriptions"]) =>
  subscriptions.flatMap((sub): UpdatedSubscription[] => {
    if (sub.gaveUp) return [sub]

    const events = sub.events.filter(({ event }) => !routineEvent(event))

    return Arr.isArrayNonEmpty(events) ? [{ ...sub, events }] : []
  })

const isDone = ({ ended }: Turn) => Predicate.isTagged(ended?.ending, "Done")

const tellsUnreported = ({ context, reports }: LeadRecord<Turn>) =>
  Predicate.isTagged(context, "Update") &&
  reports.length === 0 &&
  showsNews({ ...context, subscriptions: importantNews(context.subscriptions) })

function replyTo(
  chain: Chain,
  running: ReadonlySet<string>,
  isShown: (part: TurnPart) => boolean,
): ReplyTurn | null {
  const [{ id, sentAt, context, ended, parts }] = chain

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
  )
    return null

  const reply = parts.filter((part) =>
    Predicate.isTagged(part, "Text") ? part.text.trim().length > 0 : isShown(part),
  )

  const important = importantNews(context.subscriptions)

  const subscriptions =
    important.length > 0 && reply.length === 0 ? context.subscriptions : important

  return { id, sentAt, ended, reply, context: { ...context, subscriptions } }
}

const withoutReply = (turn: Turn): Turn => ({
  ...turn,
  parts: turn.parts.filter(
    (part) => !isReply(part) && !Predicate.isTagged(part, "BackgroundReply"),
  ),
})

export function transcriptRows(
  chains: Chain[],
  lead: ThreadWithLead | null | undefined,
  running: ReadonlySet<string>,
  isShown: (part: TurnPart) => boolean,
) {
  const rows: Row[] = []

  for (const chain of chains) {
    const record = lead ? recordOf(chain) : null
    const [{ id, sentAt, ended }] = chain

    if (!lead || record === null) {
      const reply = lead ? replyTo(chain, running, isShown) : null

      rows.push(reply && lead ? { reply, lead } : { chain })
      continue
    }

    if (Arr.lastNonEmpty(chain).ended === null) {
      rows.push({ chain: Arr.map(chain, withoutReply) })
      continue
    }

    if (ended === null || !chain.every(isDone) || tellsUnreported(record)) {
      const reply = replyTo(chain, running, isShown)

      rows.push(reply ? { reply, lead } : { chain })
      continue
    }

    const folded = { id, sentAt, ended, chain, ...record }
    const previous = rows.at(-1)

    if (previous && "background" in previous) previous.background.push(folded)
    else rows.push({ background: [folded], lead })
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
