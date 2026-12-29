import { useAtomValue } from "@effect/atom-react"
import {
  Issue,
  type IssuePlan,
  IssueStanding,
  type PlanDetail,
  type PlanFigure,
  type ToolCallPart,
} from "@glass/contracts"
import { Equal, Option, Predicate, Schema } from "effect"
import { ChevronRight, CircleCheck, Map as PlanIcon } from "lucide-react"
import { AsyncResult, Atom } from "effect/reactivity"
import { type ComponentProps, createContext, use, useState } from "react"
import { useHoldScrollPosition } from "@/components/message-scroller"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { IssueLinks } from "./glassLinks"
import { leadRequestsAtom } from "./leadRequests"
import { MermaidDiagram } from "./MermaidDiagram"
import { planAsked, readPlanAnswer, type SentPlanAnswer } from "./planAnswer"
import { PlanPicker, PlanQuestions, PlanSend } from "./PlanQuestions"
import { leadIssuesAtom, transcriptAtom } from "./threadsArea"
import { ThreadMarkdown } from "./TurnParts"
import { UserMessage } from "./UserMessage"

export const SAY_WHERE_ISSUE_STANDS_TOOL = "say_where_issue_stands"

const StoodIssue = Schema.fromJsonString(Schema.Struct({ issue: Issue }))

const decodeStood = Schema.decodeUnknownOption(StoodIssue)

export interface PlannedIssue {
  readonly issue: Issue
  readonly what: string
  readonly plan: IssuePlan
}

const stoodIssues = new WeakMap<typeof ToolCallPart.Type, Issue | null>()

const stoodIssueOf = (call: typeof ToolCallPart.Type): Issue | null => {
  if (call.name !== SAY_WHERE_ISSUE_STANDS_TOOL || call.status !== "done" || call.output === null)
    return null

  const known = stoodIssues.get(call)

  if (known !== undefined) return known

  const issue = Option.match(decodeStood(call.output), {
    onNone: () => null,
    onSome: (stood) => stood.issue,
  })

  stoodIssues.set(call, issue)

  return issue
}

const plannedIn = (issue: Issue): PlannedIssue | null => {
  const { standing } = issue

  return Predicate.isTagged(standing, "NeedsYou") && standing.plan !== undefined
    ? { issue, what: standing.what, plan: standing.plan }
    : null
}

export const plannedIssueOf = (call: typeof ToolCallPart.Type): PlannedIssue | null => {
  const issue = stoodIssueOf(call)

  return issue && plannedIn(issue)
}

function Figure({ figure }: { figure: PlanFigure }) {
  const [invalid, setInvalid] = useState(false)

  return (
    <figure className="flex flex-col gap-1.5">
      {invalid ? (
        <pre className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">
          {figure.mermaid}
        </pre>
      ) : (
        <MermaidDiagram
          source={figure.mermaid}
          onInvalid={() => setInvalid(true)}
          className="rounded-md border bg-background p-2"
        />
      )}
      <figcaption className="text-xs text-muted-foreground">{figure.caption}</figcaption>
    </figure>
  )
}

function PlanDetails({ details }: { details: ReadonlyArray<PlanDetail> }) {
  const holdScrollPosition = useHoldScrollPosition()

  return (
    <div className="flex flex-col">
      {details.map((detail) => (
        <Collapsible key={detail.title} onOpenChange={holdScrollPosition}>
          <CollapsibleTrigger className="group flex w-full items-center gap-1.5 py-1 text-left text-sm font-medium">
            <ChevronRight
              aria-hidden
              className="size-3.5 shrink-0 transition-transform duration-150 ease-out group-data-open:rotate-90 motion-reduce:transition-none"
            />
            {detail.title}
          </CollapsibleTrigger>
          <CollapsibleContent className="h-auto [interpolate-size:allow-keywords] overflow-hidden transition-[height,opacity] duration-150 ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 motion-safe:data-starting-style:h-0 motion-safe:data-ending-style:h-0">
            <div className="pb-2 pl-5 text-sm">
              <ThreadMarkdown text={detail.markdown} />
            </div>
          </CollapsibleContent>
        </Collapsible>
      ))}
    </div>
  )
}

const sameStanding = (one: Issue, other: Issue) =>
  JSON.stringify(Schema.encodeSync(IssueStanding)(one.standing)) ===
  JSON.stringify(Schema.encodeSync(IssueStanding)(other.standing))

interface PlanCall {
  readonly number: number
  readonly toolCallId: string
  answer: SentPlanAnswer | null
}

export type PlanAnswers = ReadonlyMap<string, SentPlanAnswer>

const plansAskedAtom = Atom.family((leadId: string) =>
  Atom.make((get) => {
    const transcript = AsyncResult.value(get(transcriptAtom(leadId)))
    const calls: Array<PlanCall> = []
    const answers = new Map<string, SentPlanAnswer>()
    const waiting = new Map<number, { call: PlanCall; plan: IssuePlan }>()

    const hear = (message: string) => {
      for (const [number, { call, plan }] of waiting) {
        const answer = readPlanAnswer(number, plan, message)

        if (answer === null) continue

        call.answer = answer
        answers.set(message, answer)
        waiting.delete(number)
      }
    }

    for (const turn of Option.isSome(transcript) ? transcript.value.turns : []) {
      hear(turn.message)

      for (const part of turn.parts) {
        if (Predicate.isTagged(part, "Steer")) hear(part.message)

        if (!Predicate.isTagged(part, "ToolCall")) continue

        const issue = stoodIssueOf(part)

        if (issue === null) continue

        const { number } = issue
        const planned = plannedIn(issue)

        waiting.delete(number)

        if (planned === null) continue

        const call = { number, toolCallId: part.toolCallId, answer: null }
        calls.push(call)
        waiting.set(number, { call, plan: planned.plan })
      }
    }

    return { calls, answers }
  }).pipe(Atom.withEquality(Equal.equals)),
)

const noPlanAnswers: PlanAnswers = new Map()

export const noPlanAnswersAtom: Atom.Atom<PlanAnswers> = Atom.make(noPlanAnswers)

export const planAnswersAtom = Atom.family((leadId: string) =>
  Atom.map(plansAskedAtom(leadId), ({ answers }): PlanAnswers => answers).pipe(
    Atom.withEquality(Equal.equals),
  ),
)

export const PlanAnswersContext = createContext(noPlanAnswers)

export function SentMessage(props: ComponentProps<typeof UserMessage>) {
  const answer = use(PlanAnswersContext).get(props.message)

  if (answer === undefined) return <UserMessage {...props} />

  return (
    <UserMessage
      {...props}
      label={[props.label, answer.label].filter(Predicate.isString).join(" · ")}
      message={answer.added}
    />
  )
}

const statusOf = (live: boolean, revised: boolean, answer: SentPlanAnswer | null) => {
  if (live) return "Needs your call"

  if (revised) return "Revised"

  if (answer === null) return "No longer asking"

  return answer.summary === "" ? "You replied" : "You answered"
}

export function PlanInChat(props: { planned: PlannedIssue; toolCallId: string }) {
  const { issue: asked, what, plan } = props.planned
  const { leadId, number } = asked
  const current = useAtomValue(leadIssuesAtom(leadId)).find((one) => one.number === number)
  const { calls } = useAtomValue(plansAskedAtom(leadId))
  const latest = calls.findLast((call) => call.number === number)?.toolCallId ?? null
  const answer = calls.find((call) => call.toolCallId === props.toolCallId)?.answer ?? null
  const picks = answer?.picks ?? []
  const { issues } = useAtomValue(leadRequestsAtom(leadId))
  const listed = issues.find(({ issue }) => issue.number === number)
  const openIssue = use(IssueLinks)
  const [unfolded, setUnfolded] = useState(false)

  const live =
    current !== undefined &&
    sameStanding(current, asked) &&
    (latest === null || latest === props.toolCallId)

  const title = current?.title ?? asked.title

  const heading = (
    <span className="flex min-w-0 items-center gap-1 truncate">
      <span className="shrink-0 font-medium">Plan</span>
      <span className="text-muted-foreground">·</span>
      {openIssue === null ? (
        <span className="text-muted-foreground">Issue {number}</span>
      ) : (
        <Button
          variant="link"
          size="xs"
          className="h-auto shrink-0 px-0 text-sm font-normal text-muted-foreground"
          onClick={() => openIssue(number)}
        >
          Issue {number}
        </Button>
      )}
      <span className="text-muted-foreground">·</span>
      <span className="min-w-0 truncate text-muted-foreground">{title}</span>
    </span>
  )

  const revised = !live && current !== undefined && planAsked(current.standing) !== null

  const status = statusOf(live, revised, answer)
  const summary = answer?.summary ?? ""

  const open = live || unfolded

  const answerable = (live && listed?.issue) || null

  return (
    <Collapsible
      open={open}
      onOpenChange={setUnfolded}
      className="grid grid-cols-1 *:col-start-1 *:row-start-1"
    >
      <CollapsibleContent className="h-auto [interpolate-size:allow-keywords] overflow-hidden transition-[height,opacity] duration-200 ease-out data-starting-style:h-6 data-starting-style:opacity-0 data-ending-style:h-6 data-ending-style:opacity-0 motion-reduce:transition-opacity">
        <article
          aria-label={`Plan for Issue ${number}`}
          data-live-plan={live ? number : undefined}
          tabIndex={live ? -1 : undefined}
          className="flex flex-col gap-3 rounded-lg border bg-card p-3 text-sm outline-none focus-visible:border-ring"
        >
          <header className="flex items-center gap-2">
            <PlanIcon aria-hidden className="size-4 shrink-0 text-info" />
            {heading}
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{status}</span>
          </header>
          <div className="flex flex-col gap-0.5">
            <p className="text-xs text-pretty text-muted-foreground">{what}</p>
            <p className="text-base leading-snug font-medium text-pretty">{plan.answer}</p>
          </div>
          {plan.figures?.map((figure, index) => (
            <Figure key={index} figure={figure} />
          ))}
          {answerable === null ? (
            <PlanQuestions plan={plan} picks={picks} onPick={null} />
          ) : (
            <PlanPicker issue={answerable} plan={plan} />
          )}
          {plan.details !== undefined && plan.details.length > 0 && (
            <PlanDetails details={plan.details} />
          )}
          {answerable !== null && <PlanSend issue={answerable} plan={plan} />}
          {!live && (
            <>
              {answer !== null && answer.added !== "" && (
                <p className="whitespace-pre-wrap">
                  <span className="text-muted-foreground">You added: </span>
                  {answer.added}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5">
                <CollapsibleTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="xs"
                      className="aria-expanded:bg-transparent aria-expanded:hover:bg-muted"
                    />
                  }
                >
                  Fold
                </CollapsibleTrigger>
              </div>
            </>
          )}
        </article>
      </CollapsibleContent>
      {!open && (
        <div className="flex h-6 items-center gap-1.5 text-xs text-muted-foreground transition-opacity delay-75 duration-150 ease-out starting:opacity-0">
          <CircleCheck aria-hidden className="size-3.5 shrink-0 text-added" />
          <span className="shrink-0">{status}</span>
          {heading}
          {summary !== "" && <span className="min-w-0 truncate text-foreground">{summary}</span>}
          <CollapsibleTrigger render={<Button variant="link" size="xs" className="px-0" />}>
            Show plan
          </CollapsibleTrigger>
        </div>
      )}
    </Collapsible>
  )
}
