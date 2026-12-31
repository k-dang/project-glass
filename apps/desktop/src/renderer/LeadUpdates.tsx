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
  isWritten,
  recordOf,
} from "@glass/contracts"
import { Array as Arr, Data, Option, Predicate } from "effect"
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

export type FoldedRecord = Completed & { chain: Chain; record: LeadRecord }

export type Row = Data.TaggedEnum<{
  Chain: { chain: Chain }
  Reply: { reply: ReplyTurn; lead: ThreadWithLead }
  Background: { records: Arr.NonEmptyReadonlyArray<FoldedRecord>; lead: ThreadWithLead }
}>

export const Row = Data.taggedEnum<Row>()

const routineEvent = (event: Event) =>
  Predicate.isTagged(event, "ThreadFinished") ||
  isMerge(event) ||
  Predicate.isTagged(event, "MergeConflictCleared")

const importantNews = (update: Update): Update => ({
  ...update,
  subscriptions: update.subscriptions.flatMap((sub): UpdatedSubscription[] => {
    if (sub.gaveUp) return [sub]

    const events = sub.events.filter(({ event }) => !routineEvent(event))

    return Arr.isArrayNonEmpty(events) ? [{ ...sub, events }] : []
  }),
})

const isDone = ({ ended }: Turn) => Predicate.isTagged(ended?.ending, "Done")

const tellsUnreported = (record: LeadRecord) =>
  Predicate.isTagged(record, "Update") &&
  record.reports.length === 0 &&
  showsNews(importantNews(record.update))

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

  const reply = parts.filter((part) => isWritten(part) || isShown(part))
  const important = importantNews(context)

  if (!showsNews(important)) return null

  const news = important.subscriptions.length > 0 && reply.length === 0 ? context : important

  return { id, sentAt, ended, reply, context: news }
}

const withoutReply = (turn: Turn): Turn => ({
  ...turn,
  parts: turn.parts.filter(
    (part) => !isReply(part) && !Predicate.isTagged(part, "BackgroundReply"),
  ),
})

function reportedWhenEnded(chain: Chain, at: number) {
  const upTo = chain.slice(0, at + 1)
  const record = Arr.isArrayNonEmpty(upTo) ? recordOf(upTo) : null

  return (
    Predicate.isTagged(record, "Update") && record.reports.some(({ id }) => id === chain[at]?.id)
  )
}

function leadRows(
  chain: Chain,
  lead: ThreadWithLead,
  running: ReadonlySet<string>,
  isShown: (part: TurnPart) => boolean,
): Row[] {
  const record = recordOf(chain)
  const [{ id, sentAt }] = chain
  const { ended } = Arr.lastNonEmpty(chain)

  const shown = (): Row[] => {
    const reported = chain.slice(
      0,
      chain.findLastIndex((_, at) => reportedWhenEnded(chain, at)) + 1,
    )

    const later = chain.slice(reported.length)

    if (Arr.isArrayNonEmpty(reported) && Arr.isArrayNonEmpty(later) && reported.every(isDone))
      return [...leadRows(reported, lead, running, isShown), Row.Chain({ chain: later })]

    const reply = replyTo(chain, running, isShown)

    return [reply ? Row.Reply({ reply, lead }) : Row.Chain({ chain })]
  }

  if (record === null) return shown()

  if (ended === null) return [Row.Chain({ chain: Arr.map(chain, withoutReply) })]

  if (!chain.every(isDone) || tellsUnreported(record)) return shown()

  return [Row.Background({ records: [{ id, sentAt, ended, chain, record }], lead })]
}

export function transcriptRows(
  chains: Chain[],
  lead: ThreadWithLead | null | undefined,
  running: ReadonlySet<string>,
  isShown: (part: TurnPart) => boolean,
) {
  if (!lead) return chains.map((chain) => Row.Chain({ chain }))

  const rows: Row[] = []

  for (const row of chains.flatMap((chain) => leadRows(chain, lead, running, isShown))) {
    const previous = rows.at(-1)

    if (Predicate.isTagged(row, "Background") && Predicate.isTagged(previous, "Background"))
      rows[rows.length - 1] = Row.Background({
        records: [...previous.records, ...row.records],
        lead,
      })
    else rows.push(row)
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
