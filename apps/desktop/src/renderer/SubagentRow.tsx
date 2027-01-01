import { ToolCallPart } from "@glass/contracts"
import { cn } from "cn"
import { Option, Schema } from "effect"
import { Bot } from "lucide-react"
import { TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace"

export type SubagentStanding = "running" | "done" | "failed" | "stopped"

const standingLooks: Record<SubagentStanding, { label: string; dot: string }> = {
  running: { label: "Running", dot: "bg-info" },
  done: { label: "Finished", dot: "bg-added" },
  failed: { label: "Failed", dot: "bg-destructive" },
  stopped: { label: "Stopped", dot: "bg-muted-foreground" },
}

export interface Subagent {
  readonly name: string
  readonly type?: string | undefined
}

const SubagentInput = Schema.fromJsonString(
  Schema.Struct({
    description: Schema.optionalKey(Schema.String),
    subagent_type: Schema.optionalKey(Schema.String),
  }),
)

const decodeSubagentInput = Schema.decodeUnknownOption(SubagentInput)

export const subagentOf = ({ input, inputSummary }: typeof ToolCallPart.Type): Subagent =>
  Option.match(decodeSubagentInput(input), {
    onNone: () => ({ name: inputSummary }),
    onSome: ({ description, subagent_type }) => ({
      name: description ?? inputSummary,
      type: subagent_type,
    }),
  })

export function SubagentIcon(props: { standing: SubagentStanding }) {
  return (
    <TraceIcon className="relative">
      <Bot />
      <span
        className={cn(
          "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-background",
          standingLooks[props.standing].dot,
        )}
      />
    </TraceIcon>
  )
}

export function TaskName({ name, type }: Subagent) {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className="truncate text-foreground">{name}</span>
      {type !== undefined && <span className="max-w-40 shrink-0 truncate text-xs"> {type}</span>}
    </span>
  )
}

export function SubagentLine(props: {
  subagent: Subagent
  standing: SubagentStanding
  spoken: string
}) {
  const { standing } = props

  return (
    <TraceLine>
      <SubagentIcon standing={standing} />
      <TraceTitle className="flex items-baseline gap-2">
        <span className="sr-only">{props.spoken} </span>
        <TaskName {...props.subagent} />
        <span
          aria-hidden
          className={cn("shrink-0 text-xs", standing === "failed" && "text-destructive")}
        >
          {standingLooks[standing].label}
        </span>
      </TraceTitle>
    </TraceLine>
  )
}
