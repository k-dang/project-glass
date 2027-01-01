import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { type DecisionFigure, type LeadQuestion, type NeedsYouLeadQuestion } from "@glass/contracts"
import { cn } from "cn"
import { ArrowDown } from "lucide-react"
import { type ReactNode, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { ConfirmationAction } from "@/components/ui/confirmation"
import { Age } from "./age"
import { artifactViewAtom } from "./artifactView"
import { answerLabel, progress, unanswered } from "./decisionAnswer"
import { DecisionQuestions } from "./DecisionQuestions"
import { focusAnswer } from "./focusAnswer"
import { type DecisionOfThread, decisionTitle } from "./leadDecisions"
import { useDecisionAnswer } from "./leadQuestionReply"
import { askedKey } from "./leadRequests"
import { MermaidDiagram } from "./MermaidDiagram"
import { Problem } from "./Problem"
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

const column = "mx-auto w-full max-w-3xl"

function Figure({ figure }: { figure: DecisionFigure }) {
  return (
    <figure className="flex flex-col gap-1.5">
      {"visualization" in figure ? (
        <VisualizationFrame id={figure.visualization} title={figure.caption} />
      ) : (
        <Diagram mermaid={figure.mermaid} />
      )}
      <figcaption className={cn(column, "text-xs text-muted-foreground")}>
        {figure.caption}
      </figcaption>
    </figure>
  )
}

function DecisionPage(props: { asked: LeadQuestion; questions: ReactNode; footer: ReactNode }) {
  const { decision, planDoc, askedAt, changed } = props.asked
  const { answer, figures = [] } = decision

  return (
    <>
      <div className="relative flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
        <div className={cn(column, "flex flex-col gap-1")}>
          <p className="text-xs text-muted-foreground">
            {changed === undefined ? "Asked " : "Revised "}
            <Age at={askedAt} className="tabular-nums" />
            {planDoc !== undefined && ` · Saved whole in the Doc ${planDoc}`}
          </p>
          {answer !== undefined && (
            <p className="text-lg leading-snug font-medium text-pretty">{answer}</p>
          )}
        </div>
        {figures.map((figure) => (
          <div
            key={"visualization" in figure ? figure.visualization : figure.mermaid}
            className={"visualization" in figure ? "mx-auto w-full max-w-6xl" : column}
          >
            <Figure figure={figure} />
          </div>
        ))}
        <div className={column}>{props.questions}</div>
      </div>
      <footer className="flex shrink-0 flex-col items-end gap-2 border-t px-6 py-3">
        {props.footer}
      </footer>
    </>
  )
}

function OpenDecision({ asking }: { asking: NeedsYouLeadQuestion }) {
  const asked = asking.question
  const { decision, planDoc, changed } = asked
  const { answers, change, ready, sending, problem, send } = useDecisionAnswer(asking)
  const show = useAtomSet(artifactViewAtom)
  const revising = isBusy(useAtomValue(standingsAtom)(asking.id)) && planDoc !== undefined
  const form = useRef<HTMLFormElement>(null)
  const open = unanswered(decision, answers)

  const goToOpen = () => {
    const question = form.current?.querySelectorAll("fieldset")[open]
    question?.scrollIntoView({ block: "center" })
    focusAnswer(question)
  }

  return (
    <form
      ref={form}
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
                {revising ? (
                  "The Thread is still working on it"
                ) : open === -1 ? (
                  progress(decision, answers)
                ) : (
                  <Button variant="link" size="sm" className="text-xs" onClick={goToOpen}>
                    {progress(decision, answers)}
                    <ArrowDown aria-hidden />
                  </Button>
                )}
              </span>
              <ConfirmationAction type="submit" disabled={revising || !ready}>
                {answerLabel(asked)}
              </ConfirmationAction>
            </div>
            <Problem problem={problem} />
          </>
        }
      />
    </form>
  )
}

export function Decision({ name, asked, asking }: DecisionOfThread) {
  return (
    <article
      data-answers={asking === null ? undefined : askedKey(asking.id)}
      aria-label={decisionTitle(name, asked)}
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
        <OpenDecision asking={asking} />
      )}
    </article>
  )
}

export function NoLongerAsking() {
  return <p className="text-xs text-muted-foreground">No longer asking</p>
}
