import type { BackgroundWork } from "@glass/contracts"
import { Bot, SquareTerminal } from "lucide-react"
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block"
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { shortLine } from "./firstLine"

const backgroundKindText: Record<BackgroundWork["kind"], string> = {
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
  return props.work.map((work, index) => <BackgroundWorkEndedLine key={index} work={work} />)
}
