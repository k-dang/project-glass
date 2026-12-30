import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  AllowRequest,
  AnswerQuestion,
  type AskedQuestion,
  type QuestionReply,
  DenyRequest,
  type RequestAnswer,
  type RequestPart,
} from "@glass/contracts"
import { cn } from "cn"
import { Match, Predicate } from "effect"
import { CircleCheck, CircleHelp, CircleSlash, CircleX, ShieldAlert } from "lucide-react"
import { type ReactNode, useId } from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block"
import {
  Confirmation,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationTitle,
} from "@/components/ui/confirmation"
import { Label } from "@/components/ui/label"
import { waitingLook } from "./standing"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { AnswerField } from "./AnswerField"
import { useAnswerDraft, writtenAnswer } from "./answerDraft"
import { useThreadAtoms } from "./thread"
import { settledProblem } from "./problems"

const useAnswer = (requestId: string) => {
  const answering = useThreadAtoms().answer(requestId)
  const answered = useAtomValue(answering)
  const answer = useAtomSet(answering)
  const problem = settledProblem(answered)

  return {
    answer: (given: RequestAnswer) => answer(given),
    sending: answered.waiting,
    problem:
      problem === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {problem.detail}
        </p>
      ),
  }
}

const expired = "No longer answerable: its Turn ended."

function Outcome(props: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-muted-foreground [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0">
      {props.icon}
      <span className="min-w-0 whitespace-pre-line">{props.children}</span>
    </p>
  )
}

const flatFrame =
  "group-data-flat/request:border-0 group-data-flat/request:bg-transparent group-data-flat/request:p-0 group-data-waiting/request:border-modified/50"

function RequestHeading(props: { waiting: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {props.children}
      {props.waiting && (
        <span className="status-label inline-flex items-center gap-1.5 text-xs font-medium text-modified">
          <CircleHelp aria-hidden className="size-4 text-modified" />
          {waitingLook.label}
        </span>
      )}
    </div>
  )
}

export function RequestCard(props: { part: RequestPart; flat?: boolean; className?: string }) {
  const { part, flat = false } = props

  return (
    <div
      data-request-id={part.requestId}
      data-flat={flat || undefined}
      data-waiting={part.status === "waiting" || undefined}
      className={cn(
        "group/request flex scroll-mt-4 flex-col",
        part.status === "waiting" &&
          "transition-[opacity,translate] duration-200 ease-out starting:translate-y-1.5 starting:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-150 motion-reduce:starting:translate-y-0",
        props.className,
      )}
    >
      {Predicate.isTagged(part, "Question") ? (
        <Questions question={part} flat={flat} />
      ) : (
        <Permission request={part} flat={flat} />
      )}
    </div>
  )
}

function Permission(props: {
  request: Extract<RequestPart, { readonly _tag: "PermissionRequest" }>
  flat: boolean
}) {
  const { request } = props
  const { answer, sending, problem } = useAnswer(request.requestId)
  const [draft, update] = useAnswerDraft(request.requestId)
  const reason = draft.text[0] ?? ""
  const titleId = useId()
  const reasonId = useId()

  return (
    <Confirmation aria-labelledby={titleId} className={flatFrame}>
      <RequestHeading waiting={!props.flat && request.status === "waiting"}>
        <ConfirmationTitle id={titleId}>
          <ShieldAlert aria-hidden />
          Allow {request.toolName}?
        </ConfirmationTitle>
      </RequestHeading>
      <CodeBlock size="sm">
        <CodeBlockContent wrap className="max-h-64">
          {request.input}
        </CodeBlockContent>
      </CodeBlock>
      {Match.value(request.status).pipe(
        Match.when("waiting", () => (
          <>
            <Label htmlFor={reasonId} className="sr-only">
              Why not? (optional)
            </Label>
            <AnswerField
              id={reasonId}
              className="shrink-0"
              placeholder="Why not? Tells the agent what to do instead (optional)"
              value={reason}
              onChange={(event) => update({ ...draft, text: [event.target.value] })}
            />
            <ConfirmationActions>
              <ConfirmationAction
                variant="outline"
                disabled={sending}
                onClick={() =>
                  answer(DenyRequest.make({ reason: reason.trim() === "" ? null : reason.trim() }))
                }
              >
                Deny
              </ConfirmationAction>
              <ConfirmationAction disabled={sending} onClick={() => answer(AllowRequest.make({}))}>
                Allow
              </ConfirmationAction>
            </ConfirmationActions>
            {problem}
          </>
        )),
        Match.when("allowed", () => <Outcome icon={<CircleCheck aria-hidden />}>Allowed</Outcome>),
        Match.when("denied", () => (
          <Outcome icon={<CircleX aria-hidden />}>
            Denied
            {request.reason !== null && `: ${request.reason}`}
          </Outcome>
        )),
        Match.when("expired", () => (
          <Outcome icon={<CircleSlash aria-hidden />}>{expired}</Outcome>
        )),
        Match.exhaustive,
      )}
    </Confirmation>
  )
}

const change = <A,>(list: ReadonlyArray<A>, index: number, value: A) => {
  const next = [...list]
  next[index] = value

  return next
}

const option = (label: string, description: string | null, control: ReactNode) => (
  <Label
    key={label}
    className="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 leading-snug font-normal group-data-flat/request:border-0 group-data-flat/request:px-2 group-data-flat/request:py-1.5 hover:bg-muted/50 has-data-checked:border-info has-data-checked:bg-info/10"
  >
    <span className="flex h-[1lh] items-center">{control}</span>
    <span className="flex flex-col gap-0.5">
      <span>{label}</span>
      {description !== null && <span className="text-xs text-muted-foreground">{description}</span>}
    </span>
  </Label>
)

function Questions(props: {
  question: Extract<RequestPart, { readonly _tag: "Question" }>
  flat: boolean
}) {
  const { question, flat } = props
  const { answer, sending, problem } = useAnswer(question.requestId)

  const [draft, update] = useAnswerDraft(question.requestId)
  const { chosen, text: typed } = draft

  const replies = question.questions.map((_, index): QuestionReply => {
    const text = typed[index]?.trim() ?? ""

    return text === ""
      ? { chosen: chosen[index] ?? [], text: null }
      : { chosen: [], text: writtenAnswer(chosen[index] ?? [], text) }
  })

  const besideAnswer = flat && question.questions.length === 1

  const ownAnswer = (index: number) => {
    const asked = question.questions[index]

    return (
      asked?.freeText && (
        <OwnAnswer
          hasChoices={asked.options.length > 0}
          chosen={chosen[index] ?? []}
          typed={typed[index] ?? ""}
          onType={(text) => update({ ...draft, text: change(typed, index, text) })}
        />
      )
    )
  }

  const title =
    question.questions.length === 1 ? "The agent asks" : "The agent asks you a few things"

  return (
    <Confirmation aria-label={title} className={flatFrame}>
      {!flat && (
        <RequestHeading waiting={question.status === "waiting"}>
          <ConfirmationTitle>
            <CircleHelp aria-hidden />
            {title}
          </ConfirmationTitle>
        </RequestHeading>
      )}
      <div className="-m-1 flex min-h-0 flex-col gap-3 overflow-y-auto p-1">
        {question.questions.map((asked, index) => (
          <QuestionView
            key={index}
            asked={asked}
            header={besideAnswer ? null : asked.header}
            ownAnswer={!besideAnswer && ownAnswer(index)}
            waiting={question.status === "waiting"}
            chosen={chosen[index] ?? []}
            onChoose={(labels) => update({ ...draft, chosen: change(chosen, index, labels) })}
            reply={question.answers?.[index] ?? null}
            answeredBy={question.answeredBy}
          />
        ))}
      </div>
      {question.status === "waiting" && (
        <>
          <ConfirmationActions>
            {besideAnswer && ownAnswer(0)}
            <ConfirmationAction
              disabled={
                sending ||
                replies.some(({ chosen: picked, text }) => picked.length === 0 && text === null)
              }
              onClick={() => answer(AnswerQuestion.make({ answers: replies }))}
            >
              Answer
            </ConfirmationAction>
          </ConfirmationActions>
          {problem}
        </>
      )}
      {question.status === "expired" && (
        <Outcome icon={<CircleSlash aria-hidden />}>{expired}</Outcome>
      )}
    </Confirmation>
  )
}

export function OwnAnswer(props: {
  hasChoices: boolean
  chosen: ReadonlyArray<string>
  typed: string
  readOnly?: boolean
  onType: (text: string) => void
}) {
  const textId = useId()
  const label = props.hasChoices ? "Or answer in your own words" : "Your answer"

  return (
    <>
      <Label htmlFor={textId} className="sr-only">
        {label}
      </Label>
      <AnswerField
        id={textId}
        placeholder={props.chosen.length > 0 ? "Add context…" : label}
        value={props.typed}
        readOnly={props.readOnly}
        onChange={(event) => props.onType(event.target.value)}
      />
    </>
  )
}

function QuestionView(props: {
  asked: AskedQuestion
  header: string | null
  ownAnswer: ReactNode
  waiting: boolean
  chosen: ReadonlyArray<string>
  onChoose: (labels: ReadonlyArray<string>) => void
  reply: QuestionReply | null
  answeredBy: string | undefined
}) {
  const { asked, header, reply } = props
  const questionId = useId()

  return (
    <fieldset
      aria-labelledby={questionId}
      className="flex flex-col gap-3 group-data-flat/request:gap-1"
    >
      <legend
        id={questionId}
        className="mb-3 flex flex-wrap items-baseline gap-2 group-data-flat/request:mb-1 group-data-flat/request:font-medium"
      >
        {header !== null && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {header}
          </span>
        )}
        <span>{asked.question}</span>
      </legend>
      {asked.detail !== null && <p className="text-muted-foreground">{asked.detail}</p>}
      {!props.waiting ? (
        reply !== null && (
          <Outcome icon={<CircleCheck aria-hidden />}>
            {props.answeredBy === undefined ? "Answered" : `Answered by ${props.answeredBy}`}:{" "}
            {reply.text ?? reply.chosen.join(", ")}
          </Outcome>
        )
      ) : (
        <>
          {asked.options.length > 0 &&
            (asked.multiSelect ? (
              <div className="flex flex-col gap-3 group-data-flat/request:gap-1">
                {asked.options.map(({ label, description }) =>
                  option(
                    label,
                    description,
                    <Checkbox
                      checked={props.chosen.includes(label)}
                      onCheckedChange={(checked) =>
                        props.onChoose(
                          checked
                            ? [...props.chosen, label]
                            : props.chosen.filter((current) => current !== label),
                        )
                      }
                    />,
                  ),
                )}
              </div>
            ) : (
              <RadioGroup
                aria-labelledby={questionId}
                className="gap-3 group-data-flat/request:gap-1"
                value={props.chosen[0] ?? null}
                onValueChange={(label) => props.onChoose([label])}
              >
                {asked.options.map(({ label, description }) =>
                  option(label, description, <RadioGroupItem value={label} />),
                )}
              </RadioGroup>
            ))}
          {props.ownAnswer}
        </>
      )}
    </fieldset>
  )
}
