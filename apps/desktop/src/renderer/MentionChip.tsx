import { harnessDefinitions, type Mention, type Mentioned } from "@glass/contracts"
import { FileText, ListTodo } from "lucide-react"
import { cn } from "cn"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { fileName } from "./fileName"
import { shortened } from "./firstLine"

const QUOTE_EXCERPT_LENGTH = 48

export const quoteExcerpt = (text: string) =>
  shortened(text.replaceAll(/\s+/g, " "), QUOTE_EXCERPT_LENGTH)

export const mentionLabel = (mentioned: Mentioned) => {
  if (mentioned.kind === "quote") return quoteExcerpt(mentioned.comment || mentioned.text)

  if (mentioned.kind === "comment") {
    const [{ author, text }] = mentioned.quoted.comments

    return `${author}: ${quoteExcerpt(text)}`
  }

  if (mentioned.kind === "model") return mentioned.name

  return mentioned.kind === "toDo" ? mentioned.title : fileName(mentioned.path)
}

const mentionTitle = (mentioned: Mention) => {
  if (mentioned.kind === "model") return harnessDefinitions[mentioned.harness].name

  return mentioned.kind === "file" ? mentioned.path : undefined
}

export function MentionIcon({ mentioned, className }: { mentioned: Mention; className: string }) {
  if (mentioned.kind === "model")
    return <AgentHarnessIcon harness={mentioned.harness} className={className} />

  const Icon = mentioned.kind === "toDo" ? ListTodo : FileText

  return <Icon aria-hidden className={cn("shrink-0", className)} />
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
      <MentionIcon mentioned={mentioned} className="size-3.5 self-center" />
      {mentionLabel(mentioned)}
    </span>
  )
}
