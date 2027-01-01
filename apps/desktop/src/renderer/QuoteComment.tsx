import type { KeyboardEvent } from "react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Textarea } from "@/components/ui/textarea"
import { shortcutLabel } from "./shortcutLabel"

const KEY_HINT = "min-w-0 bg-transparent px-0 text-current opacity-70"

const focusAtEnd = (element: HTMLTextAreaElement | null) => {
  element?.focus()
  element?.setSelectionRange(element.value.length, element.value.length)
}

export function QuoteComment(props: {
  draft: string
  onDraftChange: (draft: string) => void
  onSave: (comment: string) => void
  onSend: ((comment: string) => void) | null
  onCancel: () => void
}) {
  const { onSend } = props
  const comment = props.draft.trim()

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.key !== "Enter" || event.shiftKey) return

    event.preventDefault()

    if (onSend !== null && (event.metaKey || event.ctrlKey)) onSend(comment)
    else props.onSave(comment)
  }

  const cancelOnEscape = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.key !== "Escape") return

    event.preventDefault()
    event.stopPropagation()
    props.onCancel()
  }

  return (
    <div
      role="presentation"
      className="flex flex-col gap-2 font-sans text-sm"
      onKeyDown={cancelOnEscape}
    >
      <Textarea
        ref={focusAtEnd}
        value={props.draft}
        aria-label="Comment on the quote"
        placeholder="Add an optional comment…"
        className="max-h-40 resize-none rounded-none border-0 p-0 focus-visible:ring-0 dark:bg-transparent"
        onChange={(event) => props.onDraftChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="flex items-center justify-end gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground"
          onClick={props.onCancel}
        >
          Cancel
        </Button>
        <Button size="sm" aria-keyshortcuts="Enter" onClick={() => props.onSave(comment)}>
          Save
          <Kbd aria-hidden className={KEY_HINT}>
            ↵
          </Kbd>
        </Button>
        {onSend !== null && (
          <Button
            variant="outline"
            size="sm"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            onClick={() => onSend(comment)}
          >
            Send
            <Kbd aria-hidden className={KEY_HINT}>
              {shortcutLabel("↵")}
            </Kbd>
          </Button>
        )}
      </div>
    </div>
  )
}
