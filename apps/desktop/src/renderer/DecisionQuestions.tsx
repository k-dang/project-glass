import {
  type Decision,
  DecisionLevel,
  type DecisionOption,
  type DecisionQuestion,
} from "@glass/contracts"
import { cn } from "cn"
import { ChevronRight } from "lucide-react"
import { useId } from "react"
import { Badge } from "@/components/ui/badge"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { noAnswer, type QuestionAnswer } from "./decisionAnswer"
import { submitWithEnter } from "./AnswerField"
import { OwnAnswer } from "./RequestCard"

const pickable =
  "transition-colors in-data-readonly:cursor-default has-data-checked:border-info has-data-checked:bg-info/10"

const quietMark = "h-auto px-1.5 py-0 text-2xs font-normal text-muted-foreground"

function Marks({ option, skippable }: { option: DecisionOption; skippable: boolean }) {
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

function Level({ level }: { level: DecisionLevel }) {
  return (
    <span className="flex items-center gap-1.5 font-medium">
      <span aria-hidden className="flex gap-0.5">
        {DecisionLevel.literals.map((step, index) => (
          <span
            key={step}
            className={cn(
              "h-1.5 w-2 rounded-xs",
              index <= DecisionLevel.literals.indexOf(level) ? "bg-foreground" : "bg-border",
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
  cell: "grid grid-cols-[5.25rem_1fr] pl-6.5 @sm:flex @sm:flex-col @sm:pl-0",
  quality: "@sm:sr-only",
}

const wideTable = {
  heading: "hidden @lg:grid",
  cell: "grid grid-cols-[5.25rem_1fr] pl-6.5 @lg:flex @lg:flex-col @lg:pl-0",
  quality: "@lg:sr-only",
}

const tableLook = (qualities: number): TableLook => {
  if (qualities <= 1) return { ...narrowTable, row: "@sm:grid-cols-[3fr_2fr]" }

  if (qualities === 2) return { ...narrowTable, row: "@sm:grid-cols-[5fr_4fr_4fr]" }

  if (qualities === 3) return { ...wideTable, row: "@lg:grid-cols-[4fr_3fr_3fr_3fr]" }

  return { ...wideTable, row: "@lg:grid-cols-[4fr_3fr_3fr_3fr_3fr]" }
}

function OptionRow(props: {
  option: DecisionOption
  skippable: boolean
  look: TableLook
  onPress: () => void
}) {
  const { option, skippable, look, onPress } = props

  return (
    <Label
      className={cn(
        "grid cursor-pointer items-start gap-x-3 gap-y-1 rounded-md border px-3 py-2.5 leading-snug font-normal hover:bg-muted/50",
        option.tradeoffs !== undefined && look.row,
        pickable,
      )}
    >
      <span className="flex min-w-0 items-start gap-2.5">
        <span className="flex h-[1lh] items-center">
          <RadioGroupItem value={option.label} onClick={onPress} onKeyDown={submitWithEnter} />
        </span>
        <span className="flex min-w-0 flex-col items-start gap-1">
          <span className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 font-medium break-words">{option.label}</span>
            <Marks option={option} skippable={skippable} />
          </span>
          {option.why !== undefined && (
            <span className="text-xs text-pretty text-muted-foreground">{option.why}</span>
          )}
        </span>
      </span>
      {option.tradeoffs?.map(({ quality, level, because }) => (
        <span key={quality} className={cn("min-w-0 gap-0.5 text-xs", look.cell)}>
          <Level level={level} />
          <span className="min-w-0 text-pretty text-muted-foreground">
            <span className={cn("text-foreground", look.quality)}>{quality}: </span>
            {because}
          </span>
        </span>
      ))}
    </Label>
  )
}

const optionsInOrder = ({ options = [] }: DecisionQuestion): ReadonlyArray<DecisionOption> =>
  options.toSorted(
    (one, other) => Number(other.recommended ?? false) - Number(one.recommended ?? false),
  )

function QuestionOptions(props: {
  question: DecisionQuestion
  labelledBy: string
  picked: string | null
  onPick: ((label: string | null) => void) | null
}) {
  const { question, picked, onPick } = props
  const options = optionsInOrder(question)
  const skippable = question.skippable ?? false
  const qualities = options[0]?.tradeoffs?.map(({ quality }) => quality) ?? []
  const look = tableLook(qualities.length)

  const asRows = options.some(({ why, tradeoffs }) => why !== undefined || tradeoffs !== undefined)

  const clearIfPicked = (label: string) => {
    if (label === picked) onPick?.(null)
  }

  return (
    <RadioGroup
      aria-labelledby={props.labelledBy}
      className={asRows ? "gap-1.5" : "flex w-auto flex-wrap gap-1.5"}
      value={picked}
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
          <OptionRow
            key={option.label}
            option={option}
            skippable={skippable}
            look={look}
            onPress={() => clearIfPicked(option.label)}
          />
        ) : (
          <Label
            key={option.label}
            className={cn(
              "min-h-7 cursor-pointer rounded-md border px-2.5 py-1 leading-snug hover:bg-muted/50",
              pickable,
            )}
          >
            <RadioGroupItem
              value={option.label}
              onClick={() => clearIfPicked(option.label)}
              onKeyDown={submitWithEnter}
            />
            <span className="min-w-0 break-words">{option.label}</span>
            <Marks option={option} skippable={skippable} />
          </Label>
        ),
      )}
    </RadioGroup>
  )
}

export function OwnChoices({ choices }: { choices: ReadonlyArray<string> }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex w-full items-center gap-1.5 py-1 text-left text-sm font-medium">
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 transition-transform duration-150 ease-out group-data-open:rotate-90 motion-reduce:transition-none"
        />
        What I'd settle myself
      </CollapsibleTrigger>
      <CollapsibleContent className="h-auto [interpolate-size:allow-keywords] overflow-hidden transition-[height,opacity] duration-150 ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 motion-safe:data-starting-style:h-0 motion-safe:data-ending-style:h-0">
        <ul className="flex list-disc flex-col gap-1 pb-2 pl-9 text-sm">
          {choices.map((choice, index) => (
            <li key={index} className="text-pretty break-words">
              {choice}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

export const focusAnswer = (within: Element | null | undefined) =>
  (
    within?.querySelector<HTMLElement>("[data-deny], [role=radio][aria-checked=true]") ??
    within?.querySelector<HTMLElement>("[role=radio], [role=checkbox], textarea")
  )?.focus({ preventScroll: true })

export function QuestionField(props: {
  question: DecisionQuestion
  number: number | null
  changed?: boolean
  answer: QuestionAnswer
  sending: boolean
  onAnswer: ((answer: QuestionAnswer) => void) | null
}) {
  const { question, number, changed = false, answer, sending, onAnswer } = props
  const { ask, lean, options = [] } = question
  const labelledBy = useId()

  return (
    <fieldset
      aria-labelledby={labelledBy}
      className={cn(
        "flex min-w-0 flex-col gap-2.5 py-3",
        changed && "border-l-2 border-l-info pl-3",
      )}
    >
      <div className="flex flex-col gap-0.5">
        <p id={labelledBy} className="font-medium text-pretty break-words">
          {number !== null && `${number}. `}
          {ask}
        </p>
        {changed && <p className="text-xs text-info">Changed</p>}
        {lean !== undefined && <p className="text-xs text-pretty text-muted-foreground">{lean}</p>}
      </div>
      {options.length > 0 && (
        <QuestionOptions
          question={question}
          labelledBy={labelledBy}
          picked={answer.picked}
          onPick={onAnswer === null || sending ? null : (picked) => onAnswer({ ...answer, picked })}
        />
      )}
      {onAnswer !== null && (
        <OwnAnswer
          hasChoices={options.length > 0}
          chosen={answer.picked === null ? [] : [answer.picked]}
          typed={answer.text}
          readOnly={sending}
          onType={(text) => onAnswer({ ...answer, text })}
        />
      )}
    </fieldset>
  )
}

export function DecisionQuestions(props: {
  decision: Decision
  changed?: ReadonlyArray<string> | undefined
  answers: ReadonlyArray<QuestionAnswer>
  sending?: boolean
  onChange: ((question: DecisionQuestion, answer: QuestionAnswer) => void) | null
}) {
  const { decision, changed = [], answers, sending = false, onChange } = props
  const { questions, ownChoices } = decision

  return (
    <div className="@container flex flex-col divide-y">
      {questions.map((question, index) => (
        <QuestionField
          key={question.ask}
          question={question}
          number={questions.length > 1 ? index + 1 : null}
          changed={changed.includes(question.ask)}
          answer={answers[index] ?? noAnswer}
          sending={sending}
          onAnswer={onChange && ((answer) => onChange(question, answer))}
        />
      ))}
      {ownChoices !== undefined && (
        <div className="py-2">
          <OwnChoices choices={ownChoices} />
        </div>
      )}
    </div>
  )
}
