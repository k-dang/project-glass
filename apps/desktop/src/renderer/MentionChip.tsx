import { harnessDefinitions, type Mention, type Mentioned, type Quote } from "@glass/contracts"
import { FileText, ListTodo } from "lucide-react"
import { cn } from "cn"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { fileName } from "./fileName"
import { shortened } from "./firstLine"

const QUOTE_LABEL_LENGTH = 48

export const quoteLabel = ({ comment, text }: Quote) =>
  shortened((comment === "" ? text : comment).replaceAll(/\s+/g, " "), QUOTE_LABEL_LENGTH)

export const mentionLabel = (mentioned: Mentioned) => {
  if (mentioned.kind === "quote") return quoteLabel(mentioned)

  if (mentioned.kind === "model") return mentioned.name

  return mentioned.kind === "toDo" ? mentioned.title : fileName(mentioned.path)
}

const mentionTitle = (mentioned: Mention) => {
  if (mentioned.kind === "model") return harnessDefinitions[mentioned.harness].name

  return mentioned.kind === "file" ? mentioned.path : undefined
}

function MentionIcon({ mentioned }: { mentioned: Mention }) {
  if (mentioned.kind === "model")
    return <AgentHarnessIcon harness={mentioned.harness} className="self-center" />

  const Icon = mentioned.kind === "toDo" ? ListTodo : FileText

  return <Icon aria-hidden className="size-3.5 shrink-0 self-center" />
}

export function MentionChip(props: { mentioned: Mention; className?: string }) {
  const { mentioned } = props

  return (
    <span
      data-slot="mention"
      title={mentionTitle(mentioned)}
      className={cn(
        "inline-flex items-baseline gap-1 rounded-sm bg-background/70 px-1 font-medium",
        props.className,
      )}
    >
      <MentionIcon mentioned={mentioned} />
      {mentionLabel(mentioned)}
    </span>
  )
}
