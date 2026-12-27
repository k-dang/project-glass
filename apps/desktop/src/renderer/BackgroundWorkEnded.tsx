import type { BackgroundWork } from "@glass/contracts"
import { Bot, SquareTerminal } from "lucide-react"
import type { ReactNode } from "react"
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { FailedLine } from "./FailedLine"
import { shortLine } from "./firstLine"

export const backgroundKindText: Record<BackgroundWork["kind"], string> = {
  subagent: "Subagent",
  command: "Command",
}

const backgroundOutcomeText: Record<BackgroundWork["outcome"], string> = {
  completed: "finished",
  failed: "failed",
  stopped: "was stopped",
}

export const backgroundWorkText = ({ kind, description, outcome }: BackgroundWork) =>
  `${backgroundKindText[kind]} ${shortLine(description)} ${backgroundOutcomeText[outcome]}`

function BackgroundWorkEndedLine(props: { work: BackgroundWork }) {
  const { work } = props

  const line = (
    <TraceLine status={work.outcome === "failed" ? "error" : undefined}>
      <TraceIcon>{work.kind === "subagent" ? <Bot /> : <SquareTerminal />}</TraceIcon>
      <TraceTitle>{backgroundWorkText(work)}</TraceTitle>
    </TraceLine>
  )

  if (shortLine(work.description) === work.description.trim()) return line

  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <CodeBlock size="sm">
          <CodeBlockContent wrap className="max-h-64">
            {work.description}
          </CodeBlockContent>
        </CodeBlock>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

export function BackgroundWorkEndedLines(props: { work: ReadonlyArray<BackgroundWork> }) {
  return (
    <Trace>
      {props.work.map((work, index) => (
        <BackgroundWorkEndedLine key={index} work={work} />
      ))}
    </Trace>
  )
}

export function BackgroundReply(props: {
  work: ReadonlyArray<BackgroundWork>
  failure: string | null
  children: ReactNode
}) {
  return (
    <section aria-label="Reply to background work" className="flex flex-col gap-2">
      {props.work.length === 0 ? (
        <Trace>
          <TraceLine>
            <TraceIcon>
              <SquareTerminal />
            </TraceIcon>
            <TraceTitle>Background work reported back</TraceTitle>
          </TraceLine>
        </Trace>
      ) : (
        <BackgroundWorkEndedLines work={props.work} />
      )}
      <div className="flex flex-col gap-4 border-l pl-3">
        {props.children}
        {props.failure !== null && (
          <Trace>
            <FailedLine>{props.failure}</FailedLine>
          </Trace>
        )}
      </div>
    </section>
  )
}
