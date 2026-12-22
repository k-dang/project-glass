import { useAtom, useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { Atom } from "effect/reactivity"
import { Eye } from "lucide-react"
import { Toggle } from "@/components/ui/toggle"
import { TooltipHint } from "@/components/ui/tooltip"
import { ThreadMarkdown } from "./TurnParts"

const previewingAtom = Atom.make(false).pipe(Atom.keepAlive)

export function PreviewToggle() {
  const [previewing, setPreviewing] = useAtom(previewingAtom)

  return (
    <TooltipHint content="Preview Markdown">
      <Toggle
        aria-label="Preview"
        size="sm"
        className="-mt-1 -mr-1 size-6 min-w-6 shrink-0 p-0 text-muted-foreground aria-pressed:text-foreground"
        pressed={previewing}
        onPressedChange={setPreviewing}
      >
        <Eye aria-hidden />
      </Toggle>
    </TooltipHint>
  )
}

export function LeadText(props: { text: string; className?: string }) {
  return useAtomValue(previewingAtom) ? (
    <ThreadMarkdown text={props.text} />
  ) : (
    <p className={cn("leading-relaxed whitespace-pre-wrap", props.className)}>{props.text}</p>
  )
}
