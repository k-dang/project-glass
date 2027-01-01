import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  AnswerQuestion,
  holdsTurn,
  isAsync,
  type MessageInput,
  nothingUnsent,
  type RequestPart,
  type SentMessage,
} from "@glass/contracts"
import { cn } from "cn"
import { Predicate } from "effect"
import { Atom } from "effect/reactivity"
import { ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ConfirmationAction, ConfirmationActions } from "@/components/ui/confirmation"
import { type AnswerDraft, isReply, repliesIn, withEntry } from "./answerDraft"
import { settledProblem } from "./problems"
import { QuestionFields } from "./RequestCard"
import { StandingIcon, waitingLook } from "./standing"
import { useThreadAtoms } from "./thread"
import { threadColumn } from "./threadColumn"

interface Draft extends AnswerDraft {
  readonly at: number
}

const draftAtom = Atom.family((_requestId: string) =>
  Atom.make<Draft>({ chosen: [], text: [], at: 0 }).pipe(Atom.keepAlive),
)

export const questionToDock = (waiting: ReadonlyArray<RequestPart>) => {
  const questions = waiting.flatMap((part) => (Predicate.isTagged(part, "Question") ? [part] : []))

  return questions.find(holdsTurn) ?? questions[0]
}

export function useQuestionDock(waiting: ReadonlyArray<RequestPart>, writing: boolean) {
  const question = questionToDock(waiting)
  const requestId = question?.requestId ?? ""
  const atoms = useThreadAtoms()
  const [draft, setDraft] = useAtom(draftAtom(requestId))
  const answered = useAtomValue(atoms.answer(requestId))
  const answer = useAtomSet(atoms.answer(requestId))
  const dismissed = useAtomValue(atoms.dismiss(requestId))
  const dismiss = useAtomSet(atoms.dismiss(requestId))
  const [shown, setShown] = useState({ requestId, open: !writing })

  if (shown.requestId !== requestId) setShown({ requestId, open: !writing })

  const asked = question?.questions[draft.at]

  if (question === undefined || asked === undefined) return null

  const { questions } = question
  const isLast = draft.at === questions.length - 1
  const sending = answered.waiting || dismissed.waiting
  const chosen = draft.chosen[draft.at] ?? []
  const typed = draft.text[draft.at] ?? ""
  const placeholder = chosen.length > 0 ? "Add context…" : "Answer in your own words"
  const written = repliesIn(questions, draft)[draft.at]

  const submit = (message: string) => {
    const next = { ...draft, text: withEntry(draft.text, draft.at, message) }
    const replies = repliesIn(questions, next)
    const unanswered = replies.findIndex((reply) => !isReply(reply))
    setDraft({ ...next, at: !isLast ? draft.at + 1 : unanswered === -1 ? draft.at : unanswered })

    if (isLast && unanswered === -1) answer(AnswerQuestion.make({ answers: replies }))
  }

  return {
    dock: (
      <div data-slot="question-dock" className="-mb-px px-6 @max-md/chat:px-3">
        <Collapsible
          open={shown.open}
          onOpenChange={(open) => setShown({ requestId, open })}
          className={cn(threadColumn, "rounded-t-xl border bg-card")}
          render={<section />}
          aria-label="Question"
        >
          <div className="relative flex h-9 items-center gap-1 px-3 text-xs text-muted-foreground">
            {!shown.open && <StandingIcon look={waitingLook} className="mr-1" />}
            <span className="shrink-0 font-medium">Question</span>
            <span className="min-w-0 flex-1 truncate">
              {shown.open
                ? !isAsync(question) && "· The agent waits for your answer"
                : `· ${asked.question}`}
            </span>
            {questions.length > 1 && (
              <>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="z-10"
                  aria-label="Previous question"
                  disabled={draft.at === 0}
                  onClick={() => setDraft({ ...draft, at: draft.at - 1 })}
                >
                  <ChevronLeft />
                </Button>
                <span aria-live="polite" className="tabular-nums">
                  {draft.at + 1}/{questions.length}
                </span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="z-10"
                  aria-label="Next question"
                  disabled={isLast}
                  onClick={() => setDraft({ ...draft, at: draft.at + 1 })}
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
              key={draft.at}
              asked={asked}
              header={asked.header}
              chosen={chosen}
              onChoose={(labels) =>
                setDraft({ ...draft, chosen: withEntry(draft.chosen, draft.at, labels) })
              }
            />
            <ConfirmationActions>
              <ConfirmationAction
                disabled={sending || written === undefined || !isReply(written)}
                onClick={() => submit(typed)}
              >
                {isLast ? "Answer" : "Next"}
              </ConfirmationAction>
            </ConfirmationActions>
          </CollapsibleContent>
        </Collapsible>
      </div>
    ),
    problem: settledProblem(answered) ?? settledProblem(dismissed),
    box: shown.open
      ? {
          composed: { message: typed, images: [] },
          setComposed: (update: (current: SentMessage) => SentMessage) =>
            setDraft((current) => ({
              ...current,
              text: withEntry(
                current.text,
                draft.at,
                update({ ...nothingUnsent, message: current.text[draft.at] ?? "" }).message,
              ),
            })),
          send: ({ message }: MessageInput) => {
            submit(message)

            return Promise.resolve(true)
          },
          steer: null,
          recall: null,
          commands: [],
          sendNextQueued: undefined,
          textOnly: true,
          allowEmpty: chosen.length > 0,
          blocked: sending || !asked.freeText,
          placeholder: asked.freeText ? placeholder : "Choose an option above",
        }
      : null,
  }
}
