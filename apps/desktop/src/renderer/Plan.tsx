import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import type { PlanDetail, PlanFigure } from "@glass/contracts"
import { Exit } from "effect"
import { Atom } from "effect/reactivity"
import { ChevronRight } from "lucide-react"
import { useState } from "react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ConfirmationAction } from "@/components/ui/confirmation"
import { Age } from "./age"
import { artifactViewAtom } from "./artifactView"
import { answerIssueFn } from "./issueReply"
import { MermaidDiagram } from "./MermaidDiagram"
import { planApproval, questionKey, revisedQuestions, unanswered } from "./planAnswer"
import type { usePlanOf } from "./plannedIssue"
import { PlanQuestions, progress } from "./PlanQuestions"
import { problemText, settledProblem } from "./problems"
import { isBusy, standingsAtom } from "./standing"
import { ThreadMarkdown } from "./TurnParts"

const picksAtom = Atom.family((_threadId: string) =>
  Atom.make<Readonly<Record<string, string>>>({}).pipe(Atom.keepAlive),
)

const approveAtom = Atom.family((_threadId: string) => answerIssueFn().pipe(Atom.keepAlive))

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
  return (
    <div className="flex flex-col">
      {details.map((detail) => (
        <Collapsible key={detail.title}>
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

export function Plan(props: NonNullable<ReturnType<typeof usePlanOf>>) {
  const { planned, earlier, asking } = props
  const { threadId, doc, plan, presentedAt } = planned.presented
  const [picked, setPicked] = useAtom(picksAtom(threadId))
  const approving = useAtomValue(approveAtom(threadId))
  const approve = useAtomSet(approveAtom(threadId), { mode: "promiseExit" })
  const show = useAtomSet(artifactViewAtom)
  const busy = isBusy(useAtomValue(standingsAtom)(threadId))
  const problem = settledProblem(approving)

  const picks = plan.questions.map((question) => picked[questionKey(question)])

  const send = async () => {
    if (asking === null) return

    const exit = await approve({ issue: asking, message: planApproval(planned, picks) })

    if (Exit.isSuccess(exit)) show(null)
  }

  return (
    <article
      aria-label={`Plan for Issue ${planned.number}`}
      className="flex h-full min-h-0 flex-col text-sm"
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-6">
          <div className="flex flex-col gap-1">
            <p className="text-xs text-muted-foreground">
              {earlier === undefined ? "Presented " : "Revised "}
              <Age at={presentedAt} className="tabular-nums" />
              {` · Saved whole in the Doc ${doc}`}
            </p>
            <p className="text-lg leading-snug font-medium text-pretty">{plan.answer}</p>
          </div>
          {plan.figures?.map((figure) => (
            <Figure key={figure.mermaid} figure={figure} />
          ))}
          <PlanQuestions
            plan={plan}
            revised={revisedQuestions(plan, earlier?.presented.plan)}
            picks={picks}
            onPick={
              asking === null || approving.waiting
                ? null
                : (question, label) => setPicked({ ...picked, [questionKey(question)]: label })
            }
          />
          {plan.details !== undefined && plan.details.length > 0 && (
            <PlanDetails details={plan.details} />
          )}
        </div>
      </div>
      <footer className="flex shrink-0 flex-col items-end gap-2 border-t px-6 py-3">
        {asking === null ? (
          <p className="text-xs text-muted-foreground">No longer asking</p>
        ) : (
          <div className="flex items-center gap-3">
            <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
              {busy ? "The Thread is still working on it" : progress(plan, picks)}
            </span>
            <ConfirmationAction
              disabled={busy || approving.waiting || unanswered(plan, picks) !== -1}
              onClick={send}
            >
              Approve and build
            </ConfirmationAction>
          </div>
        )}
        {problem !== null && asking !== null && (
          <p role="alert" className="text-xs text-destructive">
            {problemText(problem)}
          </p>
        )}
      </footer>
    </article>
  )
}
