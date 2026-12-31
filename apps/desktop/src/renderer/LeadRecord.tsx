import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  CREATE_THREAD_TOOL,
  type DecisionAnswered,
  isMerge,
  type PullRequestRef,
  SEND_THREAD_MESSAGE_TOOL,
  type TurnPart,
} from "@glass/contracts"
import { DateTime, Predicate } from "effect"
import { ChevronRight } from "lucide-react"
import type { ReactNode } from "react"
import { useHoldScrollPosition } from "@/components/message-scroller"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { leadRequestsAtom } from "./leadRequests"
import { type FoldedRecord, LeadUpdate, useUpdateText } from "./LeadUpdates"
import { plural } from "./plural"
import { usePullRequestLabel } from "./pullRequestLabel"
import type { ThreadWithLead } from "./Leads"
import { markReportReadAtom } from "./needsYou"
import { toolCallsOf } from "./toolCalls"
import { ChainedTurnParts } from "./TurnParts"
import { UserMessage } from "./UserMessage"

const answerText = ({ asked, isPlan }: typeof DecisionAnswered.Type) =>
  isPlan ? `You approved the plan “${asked}”` : `You answered “${asked}”`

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
  records: ReadonlyArray<FoldedRecord>,
  label: (ref: PullRequestRef) => string,
) {
  const merges = records.flatMap(({ context }) =>
    Predicate.isTagged(context, "Update")
      ? context.subscriptions.flatMap(({ events }) =>
          events.flatMap(({ event }) =>
            isMerge(event) ? [`${label(event.pullRequest)} merged`] : [],
          ),
        )
      : [],
  )

  return [plural(records.length, "background update"), ...new Set(merges)].join(" · ")
}

function LeadFold(props: {
  title: ReactNode
  children: ReactNode
  nested?: boolean
  onOpen?: () => void
}) {
  const holdScrollPosition = useHoldScrollPosition()

  return (
    <Collapsible
      className={props.nested ? undefined : "border-t pt-3"}
      onOpenChange={(open) => {
        holdScrollPosition()

        if (open) props.onOpen?.()
      }}
    >
      <CollapsibleTrigger className="group flex max-w-full items-center gap-1 text-left text-xs text-muted-foreground hover:text-foreground">
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 transition-transform duration-150 ease-out group-data-open:rotate-90 motion-reduce:transition-none"
        />
        {props.title}
      </CollapsibleTrigger>
      <CollapsibleContent className="h-auto [interpolate-size:allow-keywords] overflow-hidden transition-[height,opacity] duration-150 ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 motion-safe:data-starting-style:h-0 motion-safe:data-ending-style:h-0">
        <div className="flex flex-col gap-3 pt-3">{props.children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function BackgroundUpdates({
  lead,
  records,
}: {
  lead: ThreadWithLead
  records: ReadonlyArray<FoldedRecord>
}) {
  const label = usePullRequestLabel(lead.id)

  return (
    <LeadFold title={backgroundTitle(records, label)}>
      {records.map((record) => (
        <LeadRecord key={record.id} record={record} lead={lead} />
      ))}
    </LeadFold>
  )
}

function LeadRecord({ record, lead }: { record: FoldedRecord; lead: ThreadWithLead }) {
  const { chain, context, reports } = record
  const updateText = useUpdateText()
  const markRead = useAtomSet(markReportReadAtom)
  const unread = useAtomValue(leadRequestsAtom(lead.id)).reports
  const [{ message, images }] = chain
  const did = reports.length > 0 ? "reported" : leadDid(chain.flatMap(({ parts }) => parts))
  const at = DateTime.toDateUtc(record.sentAt)

  const whatHappened = Predicate.isTagged(context, "Update")
    ? updateText(context)
    : answerText(context)

  return (
    <LeadFold
      nested
      title={
        <>
          <time
            dateTime={at.toISOString()}
            title={at.toLocaleString()}
            className="mr-1 shrink-0 tabular-nums"
          >
            {at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
          </time>
          <span className="truncate">
            {[whatHappened, did && `${lead.name} ${did}`].filter(Boolean).join(" · ")}
          </span>
        </>
      }
      onOpen={() => {
        for (const { id } of reports)
          if (unread.some(({ report }) => report.turnId === id))
            markRead({ leadId: lead.id, turnId: id })
      }}
    >
      {Predicate.isTagged(context, "Update") ? (
        <LeadUpdate {...context} compact />
      ) : (
        <UserMessage message={message} images={images} />
      )}
      {chain.map((turn) => (
        <div key={turn.id} className="flex flex-col gap-3">
          <ChainedTurnParts turn={turn} />
        </div>
      ))}
    </LeadFold>
  )
}
