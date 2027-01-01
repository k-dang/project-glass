import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  AnswerQuestion,
  holdsTurn,
  isAsync,
  isNothingUnsent,
  nothingUnsent,
  type RequestPart,
  type SentMessage,
} from "@glass/contracts"
import { cn } from "cn"
import { Exit, Predicate } from "effect"
import { ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ConfirmationAction, ConfirmationActions } from "@/components/ui/confirmation"
import { isReply, repliesIn, useAnswerDraft, withEntry } from "./answerDraft"
import type { Writing } from "./MessageBox"
import { settledProblem } from "./problems"
import { QuestionFields } from "./RequestCard"
import { StandingIcon, waitingLook } from "./standing"
import { useThreadAtoms } from "./thread"
import { threadColumn } from "./threadColumn"

export const questionsIn = (waiting: ReadonlyArray<RequestPart>) =>
  waiting.flatMap((part) => (Predicate.isTagged(part, "Question") ? [part] : []))

export function useQuestionDock(waiting: ReadonlyArray<RequestPart>, unsent: SentMessage) {
  const atoms = useThreadAtoms()

  const [shown, setShown] = useState({
    requestId: "",
    at: 0,
    open: false,
    focusMessage: false,
    unsentText: unsent.message,
  })

  const [shownDraft] = useAnswerDraft(atoms.composerKey, shown.requestId)
  const open = questionsIn(waiting)
  const waitedOn = open.find(holdsTurn)

  const halfAnswered =
    shown.open &&
    (shownDraft.chosen.some(({ length }) => length > 0) || shownDraft.text.some(Boolean))
      ? open.find(({ requestId }) => requestId === shown.requestId)
      : undefined

  const question = halfAnswered ?? waitedOn ?? open[0]
  const requestId = question?.requestId ?? ""
  const hasMessage = !isNothingUnsent(unsent)
  const unsentText = unsent.message

  if (shown.requestId !== requestId)
    setShown({ requestId, at: 0, open: !hasMessage, focusMessage: false, unsentText })
  else if (shown.open && hasMessage && unsentText !== shown.unsentText)
    setShown({ ...shown, open: false, focusMessage: true })

  const [draft, setDraft] = useAnswerDraft(atoms.composerKey, requestId)
  const answered = useAtomValue(atoms.answer(requestId))
  const answer = useAtomSet(atoms.answer(requestId), { mode: "promiseExit" })
  const dismissed = useAtomValue(atoms.dismiss(requestId))
  const dismiss = useAtomSet(atoms.dismiss(requestId))
  const { at } = shown
  const asked = question?.questions[at]

  if (question === undefined || asked === undefined) return null

  const { questions } = question
  const isLast = at === questions.length - 1
  const sending = answered.waiting || dismissed.waiting
  const chosen = draft.chosen[at] ?? []
  const typed = draft.text[at] ?? ""
  const placeholder = chosen.length > 0 ? "Add context…" : "Answer in your own words"
  const reply = repliesIn(questions, draft)[at]

  const stepTo = (next: number) => setShown((current) => ({ ...current, at: next }))

  const submit = async (message: string) => {
    const next = { ...draft, text: withEntry(draft.text, at, message) }
    const replies = repliesIn(questions, next)
    const unanswered = replies.findIndex((given) => !isReply(given))

    if (isLast && unanswered === -1)
      return Exit.isSuccess(await answer(AnswerQuestion.make({ answers: replies })))

    setDraft(next)
    stepTo(isLast ? unanswered : at + 1)

    return true
  }

  const note = !isAsync(question)
    ? "· The agent waits for your answer"
    : waitedOn && "· The agent waits for your answer to another question"

  const box: Writing = {
    composerKey: undefined,
    composed: { message: typed, images: [] },
    setComposed: (update) =>
      setDraft((current) => ({
        ...current,
        text: withEntry(
          current.text,
          at,
          update({ ...nothingUnsent, message: current.text[at] ?? "" }).message,
        ),
      })),
    send: ({ message }) => submit(message),
    steer: null,
    sendNextQueued: undefined,
    recall: null,
    commands: [],
    suggestions: [],
    attachment: undefined,
    textOnly: true,
    allowEmpty: chosen.length > 0,
    blocked: sending || !asked.freeText,
    placeholder: asked.freeText ? placeholder : "Choose an option above",
  }

  return {
    dock: (
      <div data-slot="question-dock" className="-mb-px px-6 @max-md/chat:px-3">
        <Collapsible
          open={shown.open}
          onOpenChange={(opens) =>
            setShown({ ...shown, open: opens, focusMessage: false, unsentText })
          }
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
              <ConfirmationAction
                disabled={sending || reply === undefined || !isReply(reply)}
                onClick={() => void submit(typed)}
              >
                {isLast ? "Answer" : "Next"}
              </ConfirmationAction>
            </ConfirmationActions>
          </CollapsibleContent>
        </Collapsible>
      </div>
    ),
    problem: settledProblem(answered) ?? settledProblem(dismissed),
    box: shown.open ? box : null,
    focusMessage: shown.focusMessage,
  }
}
