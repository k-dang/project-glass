import type { KeyboardEvent } from "react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Textarea } from "@/components/ui/textarea"
import { shortcutLabel } from "./shortcutLabel"

const focusAtEnd = (element: HTMLTextAreaElement | null) => {
  element?.focus()
  element?.setSelectionRange(element.value.length, element.value.length)
}

export function QuoteComment(props: {
  text: string
  draft: string
  onDraftChange: (draft: string) => void
  saveLabel: string
  onSave: (comment: string) => void
  onSend: (comment: string) => void
  onCancel: () => void
}) {
  const comment = props.draft.trim()

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()

      if (event.metaKey || event.ctrlKey) props.onSend(comment)
      else props.onSave(comment)
    } else if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      props.onCancel()
    }
  }

  return (
    <div className="flex flex-col gap-2 font-sans text-sm">
      <blockquote className="max-h-32 overflow-y-auto border-l-2 pl-2 text-xs whitespace-pre-wrap text-muted-foreground wrap-anywhere">
        {props.text}
      </blockquote>
      <Textarea
        ref={focusAtEnd}
        value={props.draft}
        aria-label="Comment on the quote"
        placeholder="Add an optional comment…"
        className="max-h-40 bg-background"
        onChange={(event) => props.onDraftChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto flex items-center gap-1 text-xs text-muted-foreground">
          <Kbd>{shortcutLabel("↵")}</Kbd> to send
        </span>
        <Button variant="ghost" size="sm" onClick={props.onCancel}>
          Cancel
        </Button>
        <Button size="sm" onClick={() => props.onSave(comment)}>
          {props.saveLabel}
        </Button>
      </div>
    </div>
  )
}
