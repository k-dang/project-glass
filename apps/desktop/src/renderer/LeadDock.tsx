import { useAtom, useAtomValue } from "@effect/atom-react"
import { decisionSummary, type NeedsYouLeadQuestion } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { DateTime } from "effect"
import { ChevronDown, ChevronLeft, ChevronRight, Maximize2 } from "lucide-react"
import { useRef, useState } from "react"
import { flushSync } from "react-dom"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ConfirmationAction, ConfirmationActions } from "@/components/ui/confirmation"
import { isAnswered, noAnswer, unanswered } from "./decisionAnswer"
import { OwnChoices, QuestionField } from "./DecisionQuestions"
import { focusAnswer } from "./focusAnswer"
import { useOpenDecision } from "./leadDecisions"
import { useDecisionAnswer } from "./leadQuestionReply"
import { dockedRequestsAtom, minimisedAtom, selectedRequestAtom } from "./leadRequests"
import { isAboutNoThread } from "./needsYou"
import { Problem } from "./Problem"
import { RequestCard } from "./RequestCard"
import { StandingIcon, waitingLook } from "./standing"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { threadColumn } from "./threadColumn"

function PlanAsk({ item }: { item: NeedsYouLeadQuestion }) {
  const open = useOpenDecision()(item)

  return (
    <>
      <p className="text-muted-foreground break-words">{decisionSummary(item.question.decision)}</p>
      <Button size="sm" className="mt-2 self-start" onClick={() => open?.()}>
        Open plan
      </Button>
    </>
  )
}

function DecisionSteps({ item }: { item: NeedsYouLeadQuestion }) {
  const open = useOpenDecision()(item)
  const { answers, change, ready, sending, problem, send } = useDecisionAnswer(item)
  const { decision } = item.question
  const { questions, figures = [], ownChoices } = decision
  const [at, setAt] = useState(() => Math.max(unanswered(decision, answers), 0))
  const body = useRef<HTMLDivElement>(null)
  const question = questions[at]

  if (question === undefined) return null

  const answer = answers[at] ?? noAnswer
  const isLast = at === questions.length - 1
  const passable = isAnswered(answer) || (question.skippable ?? false)

  const goTo = (index: number) => {
    flushSync(() => setAt(index))
    body.current?.scrollTo({ top: 0 })
    focusAnswer(body.current)
  }

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault()

        if (!isLast) {
          if (passable) goTo(at + 1)
        } else if (ready) void send()
        else goTo(unanswered(decision, answers))
      }}
    >
      <div ref={body} className="@container relative -mx-3 min-h-0 overflow-y-auto px-3">
        {at === 0 && decision.answer !== undefined && (
          <p className="text-muted-foreground break-words">{decision.answer}</p>
        )}
        {open !== null && (
          <Button variant="outline" size="sm" className="mt-2 max-w-full" onClick={open}>
            <Maximize2 aria-hidden />
            <span className="min-w-0 truncate">
              {figures.length === 1 ? figures[0]?.caption : `Look at ${figures.length} figures`}
            </span>
          </Button>
        )}
        <QuestionField
          key={question.ask}
          question={question}
          number={null}
          answer={answer}
          sending={sending}
          onAnswer={(next) => change(question, next)}
        />
        {isLast && ownChoices !== undefined && <OwnChoices choices={ownChoices} />}
      </div>
      <div className="flex shrink-0 items-center gap-2 pt-2">
        {questions.length > 1 && (
          <>
            <ol aria-label="Questions" className="flex items-center">
              {questions.map(({ ask }, index) => (
                <li key={ask}>
                  <Button
                    variant="bare"
                    aria-label={`Question ${index + 1}${isAnswered(answers[index]) ? ", answered" : ""}`}
                    aria-current={index === at ? "step" : undefined}
                    className="group flex h-6 items-center rounded-sm px-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => goTo(index)}
                  >
                    <span
                      className={cn(
                        "h-1.5 w-5 rounded-full bg-border transition-colors group-hover:bg-muted-foreground",
                        isAnswered(answers[index]) && "bg-info",
                        index === at && "ring-1 ring-foreground ring-offset-2 ring-offset-card",
                      )}
                    />
                  </Button>
                </li>
              ))}
            </ol>
            <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
              Question {at + 1} of {questions.length}
            </span>
          </>
        )}
        <ConfirmationActions className="ml-auto">
          {at > 0 && (
            <ConfirmationAction variant="ghost" onClick={() => goTo(at - 1)}>
              Back
            </ConfirmationAction>
          )}
          <ConfirmationAction type="submit" disabled={isLast ? sending || !passable : !passable}>
            {isLast ? "Answer" : "Next"}
          </ConfirmationAction>
        </ConfirmationActions>
      </div>
      <Problem problem={problem} />
    </form>
  )
}

function DecisionAsk({ item }: { item: NeedsYouLeadQuestion }) {
  return item.question.planDoc === undefined ? (
    <DecisionSteps key={DateTime.formatIso(item.question.askedAt)} item={item} />
  ) : (
    <PlanAsk item={item} />
  )
}

function LeadQuestionAsk({ item }: { item: NeedsYouLeadQuestion }) {
  const { id, name } = item

  return (
    <div className="flex min-h-0 flex-col text-sm">
      {!isAboutNoThread(item) && (
        <Link
          to="/threads/$threadId"
          params={{ threadId: id }}
          className="shrink-0 self-start text-left font-medium break-words hover:underline"
        >
          {name}
        </Link>
      )}
      <DecisionAsk item={item} />
    </div>
  )
}

export function LeadDock({ leadId }: { leadId: string }) {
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
          className={cn(
            "relative flex flex-col overflow-y-auto px-3 pb-3",
            asked.some(({ key }) => key === current.key)
              ? "max-h-[max(55vh,18rem)]"
              : "max-h-[max(38vh,18rem)]",
          )}
        >
          {requests.map(({ key, thread, part }) => (
            <div
              key={key}
              data-answers={key}
              hidden={key !== current.key}
              className="flex min-h-0 flex-col"
            >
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
                <RequestCard part={part} flat className="min-h-0" />
              </ThreadAtomsContext>
            </div>
          ))}
          {asked.map(({ key, item }) => (
            <div
              key={key}
              data-answers={key}
              hidden={key !== current.key}
              className="flex min-h-0 flex-col"
            >
              <LeadQuestionAsk item={item} />
            </div>
          ))}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
