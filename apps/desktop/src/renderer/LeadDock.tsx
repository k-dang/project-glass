import { useAtom, useAtomValue } from "@effect/atom-react"
import { decisionSummary, type IssueNeedsYou, type NeedsYouIssue } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { Predicate } from "effect"
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react"
import { use } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ConfirmationAction, ConfirmationActions } from "@/components/ui/confirmation"
import { Age } from "./age"
import { AnswerDraftsContext } from "./answerDraft"
import { Figure } from "./Decision"
import { answerLabel } from "./decisionAnswer"
import { DecisionQuestions } from "./DecisionQuestions"
import { IssueLinks } from "./glassLinks"
import { useOpenDecision } from "./issueDecision"
import { useDecisionAnswer, useIssueReply } from "./issueReply"
import { dockedRequestsAtom, minimisedAtom, pickedRequestAtom } from "./leadRequests"
import { needsYouDraftsAtom } from "./needsYou"
import { Problem } from "./Problem"
import { RequestCard } from "./RequestCard"
import { StandingIcon, stalledLook, waitingLook } from "./standing"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { threadColumn } from "./threadColumn"
import { useSelectedKey } from "./useSelectedKey"

function StalledAsk({ issue }: { issue: NeedsYouIssue }) {
  const { sending, problem, reply } = useIssueReply(issue)

  return (
    <>
      <p className="text-muted-foreground">
        <StandingIcon look={stalledLook} className="mr-1.5 inline align-[-0.125em]" />
        <span className={cn("font-medium", stalledLook.tone)}>{stalledLook.label}</span>
        {" · "}
        <Age at={issue.since} className="tabular-nums" />
        {" · Nothing is working on this Issue."}
      </p>
      <div className="mt-2 flex flex-col items-start gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={sending}
          onClick={() => reply(`Please revisit Issue ${issue.number} and update where it stands.`)}
        >
          Ask again
        </Button>
        <Problem problem={problem} />
      </div>
    </>
  )
}

function DecisionAsk({ issue, asked }: { issue: NeedsYouIssue; asked: IssueNeedsYou }) {
  const open = useOpenDecision()(issue)
  const { answers, change, ready, sending, problem, send } = useDecisionAnswer(issue, asked)
  const { decision, planDoc } = asked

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
      {decision.figures?.map((figure) => (
        <Figure key={figure.caption} figure={figure} />
      ))}
      <DecisionQuestions
        decision={decision}
        answers={answers}
        sending={sending}
        onChange={change}
        className="*:first:pt-1 *:last:pb-0"
      />
      <ConfirmationActions>
        <ConfirmationAction type="submit" disabled={!ready}>
          {answerLabel(asked)}
        </ConfirmationAction>
      </ConfirmationActions>
      <Problem problem={problem} />
    </form>
  )
}

function IssueAsk({ issue }: { issue: NeedsYouIssue }) {
  const open = use(IssueLinks)
  const { number, title, reason } = issue
  const name = `Issue ${number} · ${title}`

  return (
    <div className="text-sm">
      {open === null ? (
        <p className="font-medium break-words">{name}</p>
      ) : (
        <Button
          variant="bare"
          className="text-left font-medium break-words hover:underline"
          onClick={() => open(number)}
        >
          {name}
        </Button>
      )}
      {Predicate.isTagged(reason, "NeedsYou") ? (
        <DecisionAsk issue={issue} asked={reason} />
      ) : (
        <StalledAsk issue={issue} />
      )}
    </div>
  )
}

export function LeadDock({ leadId }: { leadId: string }) {
  const drafts = useAtomValue(needsYouDraftsAtom)
  const { requests, issues, asks, waiting } = useAtomValue(dockedRequestsAtom(leadId))
  const [minimised, setMinimised] = useAtom(minimisedAtom(leadId))
  const keys = asks.map((ask) => ask.key)
  const [selectedKey, select] = useSelectedKey(pickedRequestAtom(leadId), keys)
  const index = asks.findIndex((ask) => ask.key === selectedKey)
  const current = asks[index]

  const canStep = !minimised && asks.length > 1
  const step = (by: number) => select(keys[(index + by + keys.length) % keys.length] ?? null)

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
          {minimised && (
            <StandingIcon look={waiting === 0 ? stalledLook : waitingLook} className="mr-1" />
          )}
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
                {thread.issue !== null && <span>Issue {thread.issue}</span>}
              </div>
              <ThreadAtomsContext value={threadAtoms(thread.id)}>
                <AnswerDraftsContext value={{ conversation: thread.id, drafts }}>
                  <RequestCard part={part} flat className="min-h-0" />
                </AnswerDraftsContext>
              </ThreadAtomsContext>
            </div>
          ))}
          {issues.map(({ key, issue }) => (
            <div key={key} hidden={key !== current.key} className="shrink-0">
              <IssueAsk issue={issue} />
            </div>
          ))}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
