import { useAtomValue } from "@effect/atom-react"
import {
  Issue,
  type IssuePlan,
  IssueStanding,
  type PlanFigure,
  type PlanOption,
  type ToolCallPart,
} from "@glass/contracts"
import { cn } from "cn"
import { Option, Predicate, Schema } from "effect"
import { ChevronRight, CircleCheck, Map as PlanIcon } from "lucide-react"
import { AsyncResult, Atom } from "effect/reactivity"
import { use, useState } from "react"
import { useHoldScrollPosition } from "@/components/message-scroller"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { IssueLinks } from "./glassLinks"
import { IssueReplies } from "./LeadDock"
import { leadRequestsAtom } from "./leadRequests"
import { MermaidDiagram } from "./MermaidDiagram"
import { leadIssuesAtom, transcriptAtom } from "./threadsArea"
import { ThreadMarkdown } from "./TurnParts"

export const SAY_WHERE_ISSUE_STANDS_TOOL = "say_where_issue_stands"

const StoodIssue = Schema.fromJsonString(Schema.Struct({ issue: Issue }))

const decodeStood = Schema.decodeUnknownOption(StoodIssue)

export interface PlannedIssue {
  readonly issue: Issue
  readonly plan: IssuePlan
}

export const plannedIssueOf = (call: typeof ToolCallPart.Type): PlannedIssue | null => {
  if (call.name !== SAY_WHERE_ISSUE_STANDS_TOOL || call.status !== "done" || call.output === null)
    return null

  return Option.match(decodeStood(call.output), {
    onNone: () => null,
    onSome: ({ issue }) =>
      Predicate.isTagged(issue.standing, "NeedsYou") && issue.standing.plan !== undefined
        ? { issue, plan: issue.standing.plan }
        : null,
  })
}

export const optionsInOrder = (plan: IssuePlan): ReadonlyArray<PlanOption> =>
  plan.options.toSorted(
    (one, other) => Number(other.recommended ?? false) - Number(one.recommended ?? false),
  )

export const planReplies = (number: number, plan: IssuePlan) =>
  optionsInOrder(plan).map(({ label, recommended }) => ({
    label,
    message: `For Issue ${number}, go with ${label}.`,
    recommended: recommended ?? false,
  }))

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

function Tradeoffs({ option }: { option: PlanOption }) {
  if (option.tradeoffs === undefined) return null

  return (
    <dl className="mt-1.5 grid grid-cols-[repeat(auto-fit,minmax(6rem,1fr))] gap-x-3 gap-y-1">
      {option.tradeoffs.map(({ quality, score }) => (
        <div key={quality} className="flex flex-col gap-1">
          <dt className="text-2xs text-muted-foreground">{quality}</dt>
          <dd className="h-1.5 rounded-full bg-muted">
            <span className="sr-only">{score} of 5</span>
            <span
              aria-hidden
              className="block h-full rounded-full bg-muted-foreground"
              style={{ width: `${score * 20}%` }}
            />
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function PlanBody({ plan }: { plan: IssuePlan }) {
  const holdScrollPosition = useHoldScrollPosition()

  return (
    <div className="flex flex-col gap-3">
      <p className="text-base leading-snug font-medium text-pretty">{plan.answer}</p>
      {plan.figures?.map((figure, index) => (
        <Figure key={index} figure={figure} />
      ))}
      <ul aria-label="Options" className="flex flex-col gap-2">
        {optionsInOrder(plan).map((option) => (
          <li
            key={option.label}
            className={cn(
              "rounded-md border p-2.5",
              option.recommended && "border-foreground/40 bg-muted/40",
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{option.label}</span>
              {option.recommended && (
                <span className="rounded-full border border-added/40 px-1.5 text-2xs text-added">
                  Recommended
                </span>
              )}
            </div>
            <p className="text-xs text-pretty text-muted-foreground">{option.why}</p>
            <Tradeoffs option={option} />
          </li>
        ))}
      </ul>
      {plan.details !== undefined && plan.details.length > 0 && (
        <div className="flex flex-col border-t pt-1">
          {plan.details.map((detail) => (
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
      )}
    </div>
  )
}

const sameStanding = (one: Issue, other: Issue) =>
  JSON.stringify(Schema.encodeSync(IssueStanding)(one.standing)) ===
  JSON.stringify(Schema.encodeSync(IssueStanding)(other.standing))

const latestPlanCallAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const [leadId = "", number = ""] = key.split("#")
    const transcript = AsyncResult.value(get(transcriptAtom(leadId)))

    if (Option.isNone(transcript)) return null

    const calls = transcript.value.turns.flatMap((turn) =>
      turn.parts.flatMap((part) => {
        if (!Predicate.isTagged(part, "ToolCall")) return []

        const planned = plannedIssueOf(part)

        return planned !== null && String(planned.issue.number) === number ? [part.toolCallId] : []
      }),
    )

    return calls.at(-1) ?? null
  }),
)

export function PlanInChat(props: { planned: PlannedIssue; toolCallId: string }) {
  const { issue: asked, plan } = props.planned
  const { leadId, number } = asked
  const current = useAtomValue(leadIssuesAtom(leadId)).find((one) => one.number === number)
  const latest = useAtomValue(latestPlanCallAtom(`${leadId}#${number}`))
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

  const revised =
    !live &&
    current !== undefined &&
    Predicate.isTagged(current.standing, "NeedsYou") &&
    current.standing.plan !== undefined

  const status = live ? "Needs your call" : revised ? "Revised" : "Answered"

  const open = live || unfolded

  return (
    <Collapsible
      open={open}
      onOpenChange={setUnfolded}
      className="grid grid-cols-1 *:col-start-1 *:row-start-1"
    >
      <CollapsibleContent className="h-auto [interpolate-size:allow-keywords] overflow-hidden transition-[height,opacity] duration-200 ease-out data-starting-style:h-6 data-starting-style:opacity-0 data-ending-style:h-6 data-ending-style:opacity-0 motion-reduce:transition-opacity">
        <article
          aria-label={`Plan for Issue ${number}`}
          className="flex flex-col gap-3 rounded-lg border bg-card p-3 text-sm"
        >
          <header className="flex items-center gap-2">
            <PlanIcon aria-hidden className="size-4 shrink-0 text-info" />
            {heading}
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{status}</span>
          </header>
          <PlanBody plan={plan} />
          {live && listed !== undefined ? (
            <div className="border-t pt-1">
              <IssueReplies issue={listed.issue} />
            </div>
          ) : (
            !live && (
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
            )
          )}
        </article>
      </CollapsibleContent>
      {!open && (
        <div className="flex h-6 items-center gap-1.5 text-xs text-muted-foreground transition-opacity delay-75 duration-150 ease-out starting:opacity-0">
          <CircleCheck aria-hidden className="size-3.5 shrink-0 text-added" />
          <span className="shrink-0">{status}</span>
          {heading}
          <CollapsibleTrigger render={<Button variant="link" size="xs" className="px-0" />}>
            Show plan
          </CollapsibleTrigger>
        </div>
      )}
    </Collapsible>
  )
}
