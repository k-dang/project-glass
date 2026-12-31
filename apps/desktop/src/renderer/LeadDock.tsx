import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import { decisionSummary, type NeedsYouLeadQuestion, type NeedsYouReport } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { Predicate } from "effect"
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ConfirmationAction, ConfirmationActions } from "@/components/ui/confirmation"
import { AnswerDraftsContext } from "./answerDraft"
import { DecisionQuestions } from "./DecisionQuestions"
import { useOpenDecision } from "./leadDecisions"
import { useDecisionAnswer } from "./leadQuestionReply"
import { dockedRequestsAtom, minimisedAtom, selectedRequestAtom } from "./leadRequests"
import { useReportTitle } from "./LeadUpdates"
import { isAboutNoThread, markReportReadAtom, needsYouDraftsAtom } from "./needsYou"
import { Problem } from "./Problem"
import { RequestCard } from "./RequestCard"
import { StandingIcon, waitingLook } from "./standing"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { threadColumn } from "./threadColumn"
import { TurnParts } from "./TurnParts"

function DecisionAsk({ item }: { item: NeedsYouLeadQuestion }) {
  const open = useOpenDecision()(item)
  const { answers, change, ready, sending, problem, send } = useDecisionAnswer(item)
  const { decision, planDoc } = item.question

  if (open !== null)
    return (
      <>
        <p className="text-muted-foreground break-words">{decisionSummary(decision)}</p>
        <Button size="sm" className="mt-2" onClick={open}>
          {planDoc === undefined ? "Open" : "Open plan"}
        </Button>
      </>
    )

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
    >
      {decision.answer !== undefined && (
        <p className="text-muted-foreground break-words">{decision.answer}</p>
      )}
      <DecisionQuestions
        decision={decision}
        answers={answers}
        sending={sending}
        onChange={change}
        className="*:first:pt-1 *:last:pb-0"
      />
      <ConfirmationActions>
        <ConfirmationAction type="submit" disabled={!ready}>
          Answer
        </ConfirmationAction>
      </ConfirmationActions>
      <Problem problem={problem} />
    </form>
  )
}

function LeadQuestionAsk({ item }: { item: NeedsYouLeadQuestion }) {
  const { id, name } = item

  return (
    <div className="text-sm">
      {!isAboutNoThread(item) && (
        <Link
          to="/threads/$threadId"
          params={{ threadId: id }}
          className="text-left font-medium break-words hover:underline"
        >
          {name}
        </Link>
      )}
      <DecisionAsk item={item} />
    </div>
  )
}

function ReportAsk({ report }: { report: NeedsYouReport }) {
  const title = useReportTitle()
  const markRead = useAtomSet(markReportReadAtom)

  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="font-medium break-words">{title(report)}</p>
      <TurnParts parts={report.reply} eagerMarkdown />
      <ConfirmationActions>
        <ConfirmationAction onClick={() => markRead(report)}>Mark as read</ConfirmationAction>
      </ConfirmationActions>
    </div>
  )
}

export function LeadDock({ leadId }: { leadId: string }) {
  const drafts = useAtomValue(needsYouDraftsAtom)
  const { requests, asked, asks } = useAtomValue(dockedRequestsAtom(leadId))
  const [minimised, setMinimised] = useAtom(minimisedAtom(leadId))
  const [selectedKey, select] = useAtom(selectedRequestAtom(leadId))

  const index = Math.max(
    asks.findIndex((ask) => ask.key === selectedKey),
    0,
  )

  const current = asks[index]

  const canStep = !minimised && asks.length > 1

  const step = (by: number) => {
    const next = asks[(index + by + asks.length) % asks.length]

    if (next !== undefined) select(next.key)
  }

  if (!current) return null

  return (
    <div data-slot="lead-dock" className="-mb-px px-6 @max-md/chat:px-3">
      <Collapsible
        open={!minimised}
        onOpenChange={(open) => setMinimised(!open)}
        className={cn(threadColumn, "rounded-t-xl border bg-card")}
        render={<section />}
        aria-label="Lead requests"
      >
        <div className="relative flex h-9 items-center gap-1 px-3 text-xs text-muted-foreground">
          {minimised && <StandingIcon look={waitingLook} className="mr-1" />}
          <span className="flex-1 font-medium">Needs you</span>
          {canStep && (
            <Button
              size="icon-xs"
              variant="ghost"
              className="z-10"
              aria-label="Previous request"
              onClick={() => step(-1)}
            >
              <ChevronLeft />
            </Button>
          )}
          <span aria-live="polite" className="tabular-nums">
            {index + 1}/{asks.length}
          </span>
          {canStep && (
            <Button
              size="icon-xs"
              variant="ghost"
              className="z-10"
              aria-label="Next request"
              onClick={() => step(1)}
            >
              <ChevronRight />
            </Button>
          )}
          <CollapsibleTrigger
            aria-label="Needs you"
            className="group flex size-6 items-center justify-center rounded-t-xl outline-none after:absolute after:inset-0 after:rounded-t-xl hover:text-foreground focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            <ChevronDown aria-hidden className="size-3.5 rotate-180 group-data-open:rotate-0" />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent
          keepMounted
          className="flex max-h-[max(38vh,18rem)] flex-col overflow-y-auto px-3 pb-3"
        >
          {requests.map(({ key, thread, part }) => (
            <div key={key} hidden={key !== current.key} className="flex min-h-0 flex-col">
              <div className="mb-2 flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                <Link
                  to="/threads/$threadId"
                  params={{ threadId: thread.id }}
                  className="truncate font-medium text-foreground hover:underline"
                >
                  {thread.name}
                </Link>
              </div>
              <ThreadAtomsContext value={threadAtoms(thread.id)}>
                <AnswerDraftsContext value={{ conversation: thread.id, drafts }}>
                  <RequestCard part={part} flat className="min-h-0" />
                </AnswerDraftsContext>
              </ThreadAtomsContext>
            </div>
          ))}
          {asked.map(({ key, item }) => (
            <div key={key} hidden={key !== current.key} className="shrink-0">
              <LeadQuestionAsk item={item} />
            </div>
          ))}
          {Predicate.isTagged(current, "Report") && (
            <div key={current.key} className="shrink-0">
              <ReportAsk report={current.report} />
            </div>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
