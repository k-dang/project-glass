import type { BackgroundWork } from "@glass/contracts"
import { Predicate } from "effect"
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
import { FailedCount } from "./FailedCount"
import { FailedLine } from "./FailedLine"
import { shortLine } from "./firstLine"
import { counted } from "./plural"
import { type Subagent, SubagentLine } from "./SubagentRow"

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

export const backgroundCounts = (work: ReadonlyArray<Pick<BackgroundWork, "kind">>) => {
  const subagents = work.filter(({ kind }) => kind === "subagent").length

  return [counted(subagents, "subagent"), counted(work.length - subagents, "command")]
    .filter(Predicate.isString)
    .join(", ")
}

const namedSubagent = (description: string): Subagent => {
  const [type = "", ...name] = description.split(": ")

  if (name.length === 0) return { name: shortLine(description) }

  return {
    name: shortLine(name.join(": ")),
    type: type === "subagent" ? undefined : type,
  }
}

function BackgroundWorkEndedLine(props: { work: BackgroundWork }) {
  const { work } = props

  const line =
    work.kind === "subagent" ? (
      <SubagentLine
        subagent={namedSubagent(work.description)}
        standing={work.outcome === "completed" ? "done" : work.outcome}
        spoken={`Subagent ${backgroundOutcomeText[work.outcome]}:`}
      />
    ) : (
      <TraceLine status={work.outcome === "failed" ? "error" : undefined}>
        <TraceIcon>
          <SquareTerminal />
        </TraceIcon>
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
  const { work } = props
  const lines = work.map((ended, index) => <BackgroundWorkEndedLine key={index} work={ended} />)

  if (work.length <= 1) return <Trace>{lines}</Trace>

  const failed = work.filter(({ outcome }) => outcome === "failed").length

  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              {work.some(({ kind }) => kind === "subagent") ? <Bot /> : <SquareTerminal />}
            </TraceIcon>
            <TraceTitle>
              {backgroundCounts(work)} reported back
              <FailedCount count={failed} />
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-2">{lines}</TraceCollapsibleContent>
      </TraceCollapsible>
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
