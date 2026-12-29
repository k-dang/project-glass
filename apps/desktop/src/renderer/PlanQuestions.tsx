import {
  type IssuePlan,
  type NeedsYouIssue,
  PlanLevel,
  type PlanOption,
  type PlanQuestion,
} from "@glass/contracts"
import { cn } from "cn"
import { useId } from "react"
import { Badge } from "@/components/ui/badge"
import { ConfirmationAction } from "@/components/ui/confirmation"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { AnswerField } from "./AnswerField"
import { useIssueReply } from "./issueReply"
import { counted } from "./plural"
import { optionsInOrder, type PlanPicks, unanswered, writePlanAnswer } from "./planAnswer"

const pickable =
  "transition-colors in-data-readonly:cursor-default has-data-checked:border-info has-data-checked:bg-info/10"

const quietMark = "h-auto px-1.5 py-0 text-2xs font-normal text-muted-foreground"

function Marks({ option, skippable }: { option: PlanOption; skippable: boolean }) {
  return (
    <>
      {option.recommended && (
        <Badge
          variant="outline"
          className={cn(quietMark, !skippable && "border-added/40 text-added")}
        >
          {skippable ? "Default" : "Recommended"}
        </Badge>
      )}
      {option.current && (
        <Badge variant="outline" className={quietMark}>
          As it is today
        </Badge>
      )}
    </>
  )
}

function Level({ level }: { level: PlanLevel }) {
  return (
    <span className="flex items-center gap-1.5 font-medium">
      <span aria-hidden className="flex gap-0.5">
        {PlanLevel.literals.map((step, index) => (
          <span
            key={step}
            className={cn(
              "h-1.5 w-2 rounded-xs",
              index <= PlanLevel.literals.indexOf(level) ? "bg-foreground" : "bg-border",
            )}
          />
        ))}
      </span>
      {level}
    </span>
  )
}

interface TableLook {
  readonly row: string
  readonly heading: string
  readonly cell: string
  readonly quality: string
}

const narrowTable = {
  heading: "hidden @sm:grid",
  cell: "pl-6.5 @sm:pl-0",
  quality: "@sm:sr-only",
}

const wideTable = {
  heading: "hidden @lg:grid",
  cell: "pl-6.5 @lg:pl-0",
  quality: "@lg:sr-only",
}

const tableLook = (qualities: number): TableLook => {
  if (qualities <= 1) return { ...narrowTable, row: "@sm:grid-cols-[3fr_2fr]" }

  if (qualities === 2) return { ...narrowTable, row: "@sm:grid-cols-[5fr_4fr_4fr]" }

  if (qualities === 3) return { ...wideTable, row: "@lg:grid-cols-[4fr_3fr_3fr_3fr]" }

  return { ...wideTable, row: "@lg:grid-cols-[4fr_3fr_3fr_3fr_3fr]" }
}

function OptionRow(props: { option: PlanOption; skippable: boolean; look: TableLook }) {
  const { option, skippable, look } = props

  return (
    <Label
      className={cn(
        "grid cursor-pointer items-start gap-x-3 gap-y-2 rounded-md border px-3 py-2.5 leading-snug font-normal hover:bg-muted/50",
        option.tradeoffs !== undefined && look.row,
        pickable,
      )}
    >
      <span className="flex min-w-0 items-start gap-2.5">
        <span className="flex h-[1lh] items-center">
          <RadioGroupItem value={option.label} />
        </span>
        <span className="flex min-w-0 flex-col items-start gap-1">
          <span className="font-medium break-words">{option.label}</span>
          <Marks option={option} skippable={skippable} />
          {option.why !== undefined && (
            <span className="text-xs text-pretty text-muted-foreground">{option.why}</span>
          )}
        </span>
      </span>
      {option.tradeoffs?.map(({ quality, level, because }) => (
        <span key={quality} className={cn("flex min-w-0 flex-col gap-0.5 text-xs", look.cell)}>
          <span className={cn("text-muted-foreground", look.quality)}>{quality}</span>
          <Level level={level} />
          <span className="text-pretty text-muted-foreground">{because}</span>
        </span>
      ))}
    </Label>
  )
}

function QuestionOptions(props: {
  question: PlanQuestion
  labelledBy: string
  picked: string | undefined
  onPick: ((label: string) => void) | null
}) {
  const { question, picked, onPick } = props
  const options = optionsInOrder(question)
  const skippable = question.skippable ?? false
  const qualities = options[0]?.tradeoffs?.map(({ quality }) => quality) ?? []
  const look = tableLook(qualities.length)

  const asRows = options.some(({ why, tradeoffs }) => why !== undefined || tradeoffs !== undefined)

  return (
    <RadioGroup
      aria-labelledby={props.labelledBy}
      className={asRows ? "gap-1.5" : "flex w-auto flex-wrap gap-1.5"}
      value={picked ?? null}
      readOnly={onPick === null}
      onValueChange={(label) => onPick?.(label)}
    >
      {asRows && qualities.length > 0 && (
        <div
          aria-hidden
          className={cn("gap-x-3 px-3 text-xs text-muted-foreground", look.heading, look.row)}
        >
          <span />
          {qualities.map((quality) => (
            <span key={quality}>{quality}</span>
          ))}
        </div>
      )}
      {options.map((option) =>
        asRows ? (
          <OptionRow key={option.label} option={option} skippable={skippable} look={look} />
        ) : (
          <Label
            key={option.label}
            className={cn(
              "min-h-7 cursor-pointer rounded-md border px-2.5 py-1 leading-snug hover:bg-muted/50",
              pickable,
            )}
          >
            <RadioGroupItem value={option.label} />
            <span className="min-w-0 break-words">{option.label}</span>
            <Marks option={option} skippable={skippable} />
          </Label>
        ),
      )}
    </RadioGroup>
  )
}

export function PlanQuestions(props: {
  plan: IssuePlan
  picks: PlanPicks
  onPick: ((index: number, label: string) => void) | null
}) {
  const { plan, picks, onPick } = props
  const id = useId()

  return (
    <div className="@container flex flex-col divide-y border-y">
      {plan.questions.map((question, index) => {
        const labelledBy = `${id}-${index}`

        return (
          <div key={question.ask} className="flex flex-col gap-2.5 py-3">
            <div className="flex flex-col gap-0.5">
              <p id={labelledBy} className="font-medium text-pretty">
                {plan.questions.length > 1 && `${index + 1}. `}
                {question.ask}
              </p>
              <p className="text-xs text-pretty text-muted-foreground">{question.lean}</p>
            </div>
            <QuestionOptions
              question={question}
              labelledBy={labelledBy}
              picked={picks[index]}
              onPick={onPick === null ? null : (label) => onPick(index, label)}
            />
          </div>
        )
      })}
    </div>
  )
}

const progress = (plan: IssuePlan, picks: PlanPicks) => {
  const { questions } = plan
  const open = unanswered(plan, picks)

  if (open !== -1)
    return questions.length === 1 ? "Needs your pick" : `Question ${open + 1} needs your pick`

  const picked = questions.filter((_, index) => picks[index] !== undefined).length

  return [`${picked} of ${questions.length} picked`, counted(questions.length - picked, "default")]
    .filter((part) => part !== null)
    .join(" · ")
}

const usePlanReply = (issue: NeedsYouIssue, plan: IssuePlan) => {
  const { draft, ...rest } = useIssueReply(issue)

  return { ...rest, draft, picks: plan.questions.map((_, index) => draft.chosen[index]?.[0]) }
}

export function PlanPicker({ issue, plan }: { issue: NeedsYouIssue; plan: IssuePlan }) {
  const { draft, picks, update, sending } = usePlanReply(issue, plan)

  return (
    <PlanQuestions
      plan={plan}
      picks={picks}
      onPick={
        sending
          ? null
          : (index, label) =>
              update({
                ...draft,
                chosen: plan.questions.map((_, at) =>
                  at === index ? [label] : (draft.chosen[at] ?? []),
                ),
              })
      }
    />
  )
}

export function PlanSend({ issue, plan }: { issue: NeedsYouIssue; plan: IssuePlan }) {
  const { draft, picks, update, sending, problem, reply } = usePlanReply(issue, plan)
  const typed = draft.text[0] ?? ""
  const added = typed.trim()
  const complete = unanswered(plan, picks) === -1

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        void reply(writePlanAnswer(issue.number, plan, { picks, added }))
      }}
    >
      <AnswerField
        aria-label="Anything to add?"
        placeholder="Anything to add?"
        value={typed}
        readOnly={sending}
        onChange={(event) => update({ ...draft, text: [event.target.value] })}
      />
      <div className="flex items-center justify-end gap-3">
        <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
          {progress(plan, picks)}
        </span>
        <ConfirmationAction type="submit" disabled={sending || (!complete && added === "")}>
          {complete || added === "" ? "Send answers" : "Just reply"}
        </ConfirmationAction>
      </div>
      {problem !== null && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </form>
  )
}
