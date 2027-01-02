import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import { AnswerQuestion, holdsTurn, isAsync, type RequestPart } from "@glass/contracts"
import { cn } from "cn"
import { Predicate } from "effect"
import { ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react"
import type { FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ConfirmationAction, ConfirmationActions } from "@/components/ui/confirmation"
import {
  type AnswerDraft,
  freshQuestion,
  isReply,
  repliesIn,
  shownQuestionAtom,
  useAnswerDraft,
  withEntry,
} from "./answerDraft"
import { Problem } from "./Problem"
import { settledProblem } from "./problems"
import { OwnAnswer, QuestionFields } from "./RequestCard"
import { StandingIcon, waitingLook } from "./standing"
import { useThreadAtoms } from "./thread"
import { threadColumn } from "./threadColumn"

export const questionsIn = (waiting: ReadonlyArray<RequestPart>) =>
  waiting.flatMap((part) => (Predicate.isTagged(part, "Question") ? [part] : []))

export function QuestionDock({ waiting }: { waiting: ReadonlyArray<RequestPart> }) {
  const atoms = useThreadAtoms()
  const [last, setShown] = useAtom(shownQuestionAtom(atoms.composerKey))
  const [lastDraft] = useAnswerDraft(atoms.composerKey, last.requestId)
  const open = questionsIn(waiting)
  const waitedOn = open.find(holdsTurn)

  const halfAnswered =
    last.held &&
    last.open &&
    (lastDraft.chosen.some(({ length }) => length > 0) || lastDraft.text.some(Boolean))
      ? open.find(({ requestId }) => requestId === last.requestId)
      : undefined

  const question = halfAnswered ?? waitedOn ?? open[0]
  const requestId = question?.requestId ?? ""

  const shown = last.requestId === requestId ? last : { ...freshQuestion, requestId }
  const [draft, saveDraft] = useAnswerDraft(atoms.composerKey, requestId)
  const answered = useAtomValue(atoms.answer(requestId))
  const answer = useAtomSet(atoms.answer(requestId))
  const dismissed = useAtomValue(atoms.dismiss(requestId))
  const dismiss = useAtomSet(atoms.dismiss(requestId))
  const { at } = shown
  const asked = question?.questions[at]

  if (question === undefined || asked === undefined) return null

  const { questions } = question
  const isLast = at === questions.length - 1
  const sending = answered.waiting || dismissed.waiting
  const chosen = draft.chosen[at] ?? []
  const replies = repliesIn(questions, draft)
  const reply = replies[at]
  const problem = settledProblem(answered) ?? settledProblem(dismissed)
  const stepTo = (next: number) => setShown({ ...shown, at: next })

  const setDraft = (next: AnswerDraft) => {
    setShown({ ...shown, held: true })
    saveDraft(next)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const unanswered = replies.findIndex((given) => !isReply(given))

    if (!isLast) stepTo(at + 1)
    else if (unanswered === -1) answer(AnswerQuestion.make({ answers: replies }))
    else stepTo(unanswered)
  }

  const note = !isAsync(question)
    ? "· The agent waits for your answer"
    : waitedOn && "· The agent waits for your answer to another question"

  return (
    <div
      data-slot="question-dock"
      data-answers={atoms.composerKey}
      className="-mb-px px-6 @max-md/chat:px-3"
    >
      <Collapsible
        open={shown.open}
        onOpenChange={(opens) => setShown({ ...shown, open: opens })}
        className={cn(threadColumn, "rounded-t-xl border bg-card")}
        render={<section />}
        aria-label="Question"
      >
        <div className="relative flex h-9 items-center gap-1 px-3 text-xs text-muted-foreground">
          {!shown.open && <StandingIcon look={waitingLook} className="mr-1" />}
          <span className="shrink-0 font-medium">Question</span>
          <span className="min-w-0 flex-1 truncate">
            {shown.open ? note : `· ${asked.question}`}
          </span>
          {questions.length > 1 && (
            <>
              <Button
                size="icon-xs"
                variant="ghost"
                className="z-10"
                aria-label="Previous question"
                disabled={at === 0}
                onClick={() => stepTo(at - 1)}
              >
                <ChevronLeft />
              </Button>
              <span aria-live="polite" className="tabular-nums">
                {at + 1}/{questions.length}
              </span>
              <Button
                size="icon-xs"
                variant="ghost"
                className="z-10"
                aria-label="Next question"
                disabled={isLast}
                onClick={() => stepTo(at + 1)}
              >
                <ChevronRight />
              </Button>
            </>
          )}
          <CollapsibleTrigger
            aria-label={shown.open ? "Hide the question" : "Show the question"}
            className="group flex size-6 items-center justify-center rounded-t-xl outline-none after:absolute after:inset-0 after:rounded-t-xl hover:text-foreground focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            <ChevronDown aria-hidden className="size-3.5 rotate-180 group-data-open:rotate-0" />
          </CollapsibleTrigger>
          {isAsync(question) && (
            <Button
              size="icon-xs"
              variant="ghost"
              className="z-10"
              aria-label="Dismiss the question"
              disabled={sending}
              onClick={() => dismiss()}
            >
              <X />
            </Button>
          )}
        </div>
        <CollapsibleContent
          data-flat
          className="group/request flex max-h-[max(38vh,18rem)] flex-col gap-2 overflow-y-auto px-3 pb-3 text-sm"
        >
          <form onSubmit={submit} className="contents">
            <QuestionFields
              key={at}
              asked={asked}
              header={asked.header}
              chosen={chosen}
              onChoose={(labels) =>
                setDraft({ ...draft, chosen: withEntry(draft.chosen, at, labels) })
              }
            />
            <ConfirmationActions>
              {asked.freeText && (
                <OwnAnswer
                  hasChoices={asked.options.length > 0}
                  chosen={chosen}
                  typed={draft.text[at] ?? ""}
                  onType={(text) => setDraft({ ...draft, text: withEntry(draft.text, at, text) })}
                />
              )}
              <ConfirmationAction
                type="submit"
                disabled={sending || reply === undefined || !isReply(reply)}
              >
                {isLast ? "Answer" : "Next"}
              </ConfirmationAction>
            </ConfirmationActions>
          </form>
          <Problem problem={problem === null ? null : problem.detail} />
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
