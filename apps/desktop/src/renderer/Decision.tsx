import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type DecisionFigure,
  type IssueNeedsYou,
  type NeedsYouIssue,
  visualizationsIn,
} from "@glass/contracts"
import { cn } from "cn"
import { ChevronRight } from "lucide-react"
import { type ReactNode, useState } from "react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ConfirmationAction } from "@/components/ui/confirmation"
import { Age } from "./age"
import { artifactViewAtom } from "./artifactView"
import { progress } from "./decisionAnswer"
import { DecisionQuestions } from "./DecisionQuestions"
import type { DecisionOfThread } from "./issueDecision"
import { useDecisionAnswer } from "./issueReply"
import { MermaidDiagram } from "./MermaidDiagram"
import { isBusy, standingsAtom } from "./standing"
import { VisualizationFrame } from "./Visualization"

function Diagram({ mermaid }: { mermaid: string }) {
  const [invalid, setInvalid] = useState(false)

  return invalid ? (
    <pre className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">{mermaid}</pre>
  ) : (
    <MermaidDiagram
      source={mermaid}
      onInvalid={() => setInvalid(true)}
      className="rounded-md border bg-background p-2"
    />
  )
}

function Figure({ figure }: { figure: DecisionFigure }) {
  return (
    <figure className="flex flex-col gap-1.5">
      {"visualization" in figure ? (
        <VisualizationFrame id={figure.visualization} title={figure.caption} />
      ) : (
        <Diagram mermaid={figure.mermaid} />
      )}
      <figcaption className="text-xs text-muted-foreground">{figure.caption}</figcaption>
    </figure>
  )
}

function OwnChoices({ choices }: { choices: ReadonlyArray<string> }) {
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

const column = "mx-auto w-full max-w-3xl"

function DecisionPage(props: { asked: IssueNeedsYou; questions: ReactNode; footer: ReactNode }) {
  const { decision, doc, askedAt, changed } = props.asked
  const { answer, figures = [], ownChoices } = decision
  const hasPage = visualizationsIn(decision).length > 0

  const asking = (
    <div className={cn(column, "flex flex-col gap-4")}>
      {props.questions}
      {ownChoices !== undefined && <OwnChoices choices={ownChoices} />}
    </div>
  )

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
        <div className={cn(column, "flex flex-col gap-1")}>
          <p className="text-xs text-muted-foreground">
            {changed === undefined ? "Asked " : "Revised "}
            <Age at={askedAt} className="tabular-nums" />
            {doc !== undefined && ` · Saved whole in the Doc ${doc}`}
          </p>
          {answer !== undefined && (
            <p className="text-lg leading-snug font-medium text-pretty">{answer}</p>
          )}
        </div>
        {figures.map((figure) => (
          <div
            key={"visualization" in figure ? figure.visualization : figure.mermaid}
            className={cn(!("visualization" in figure) && column)}
          >
            <Figure figure={figure} />
          </div>
        ))}
        {!hasPage && asking}
      </div>
      {hasPage && (
        <div className="max-h-[45%] shrink-0 overflow-y-auto border-t px-6 py-2">{asking}</div>
      )}
      <footer className="flex shrink-0 flex-col items-end gap-2 border-t px-6 py-3">
        {props.footer}
      </footer>
    </>
  )
}

function OpenDecision({ asked, asking }: { asked: IssueNeedsYou; asking: NeedsYouIssue }) {
  const { decision, doc, changed, threadId } = asked
  const { answers, change, ready, sending, problem, send } = useDecisionAnswer(asking, asked)
  const show = useAtomSet(artifactViewAtom)
  const revising = isBusy(useAtomValue(standingsAtom)(threadId)) && doc !== undefined

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        void send().then((sent) => sent && show(null))
      }}
    >
      <DecisionPage
        asked={asked}
        questions={
          <DecisionQuestions
            decision={decision}
            changed={changed}
            answers={answers}
            sending={sending}
            onChange={change}
          />
        }
        footer={
          <>
            <div className="flex items-center gap-3">
              <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
                {revising ? "The Thread is still working on it" : progress(decision, answers)}
              </span>
              <ConfirmationAction type="submit" disabled={revising || !ready}>
                {doc === undefined ? "Answer" : "Approve and build"}
              </ConfirmationAction>
            </div>
            {problem !== null && (
              <p role="alert" className="text-xs text-destructive">
                {problem}
              </p>
            )}
          </>
        }
      />
    </form>
  )
}

export function Decision({ number, asked, asking }: DecisionOfThread) {
  return (
    <article
      aria-label={decisionTitle(number, asked)}
      className="flex h-full min-h-0 flex-col text-sm"
    >
      {asking === null ? (
        <DecisionPage
          asked={asked}
          questions={
            <DecisionQuestions
              decision={asked.decision}
              changed={asked.changed}
              answers={[]}
              onChange={null}
            />
          }
          footer={<NoLongerAsking />}
        />
      ) : (
        <OpenDecision asked={asked} asking={asking} />
      )}
    </article>
  )
}

export const decisionTitle = (number: number, { doc }: IssueNeedsYou) =>
  doc === undefined ? `Decision for Issue ${number}` : `Plan for Issue ${number}`

export function NoLongerAsking() {
  return <p className="text-xs text-muted-foreground">No longer asking</p>
}
