import type { SetupRun } from "@glass/contracts"
import { DateTime } from "effect"
import { LoaderCircle, SquareTerminal } from "lucide-react"
import { useState } from "react"
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { Elapsed } from "./Elapsed"
import { elapsed } from "./turnDuration"

const LIVE_LINES = 4

export function SetupLine(props: { run: SetupRun }) {
  const { command, output, startedAt, ended } = props.run
  const [opened, setOpened] = useState<boolean | null>(null)
  const failure = ended?.failure ?? null
  const running = ended === null

  const line = (
    <TraceLine status={running ? "running" : failure === null ? undefined : "error"}>
      <TraceIcon>
        {running ? <LoaderCircle className="animate-spin" /> : <SquareTerminal />}
      </TraceIcon>
      <TraceTitle>
        {running ? "Running " : failure === null && "Ran "}
        <code className="font-mono text-xs">{command}</code>
        {failure !== null && ` ${failure}`}
      </TraceTitle>
      <TraceDescription>
        {running ? (
          <Elapsed startedAt={DateTime.toEpochMillis(startedAt)} />
        ) : (
          elapsed(startedAt, ended)
        )}
      </TraceDescription>
    </TraceLine>
  )

  if (output === "") return <Trace>{line}</Trace>

  return (
    <Trace>
      <TraceCollapsible open={opened ?? (running || failure !== null)} onOpenChange={setOpened}>
        <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <CodeBlock size="sm">
            <CodeBlockContent wrap aria-label="Setup command output" className="max-h-64">
              {running ? output.split("\n").slice(-LIVE_LINES).join("\n") : output}
            </CodeBlockContent>
          </CodeBlock>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}
