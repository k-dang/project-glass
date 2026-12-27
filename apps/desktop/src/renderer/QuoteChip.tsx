import { useAtomSet } from "@effect/atom-react"
import type { Quote } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@ui-sdk/react/hover-card"
import { cn } from "cn"
import { MessageSquarePlus, PenLine, TextQuote } from "lucide-react"
import { createContext, type ReactNode, use, useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { quoteLabel } from "./MentionChip"
import { QuoteComment } from "./QuoteComment"
import { soughtQuoteAtom } from "./quoteSource"
import { ThreadAtomsContext } from "./thread"

export const SendMessage = createContext<() => void>(() => {})

export function QuoteChip(props: { quote: Quote; className?: string; children?: ReactNode }) {
  const { quote } = props
  const here = use(ThreadAtomsContext)?.composerKey === quote.threadId
  const seek = useAtomSet(soughtQuoteAtom(quote.threadId))

  return (
    <span
      data-slot="mention"
      className={cn(
        "inline-flex max-w-full items-baseline gap-1 rounded-sm bg-background/70 px-1 align-bottom font-medium",
        props.className,
      )}
    >
      <HoverCard delay={400}>
        <HoverCardTrigger
          render={
            <Link
              to="/threads/$threadId"
              params={{ threadId: quote.threadId }}
              draggable={false}
              aria-label={`Quote: ${quoteLabel(quote)}`}
              className="inline-flex min-w-0 items-baseline gap-1 rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              onClick={(event) => {
                if (here) event.preventDefault()
                seek({ ...quote })
              }}
            />
          }
        >
          <TextQuote aria-hidden className="size-3.5 shrink-0 self-center" />
          <span className="max-w-64 truncate">{quoteLabel(quote)}</span>
        </HoverCardTrigger>
        <HoverCardContent
          side="top"
          className="z-50 flex max-h-72 w-80 origin-(--transform-origin) flex-col gap-2 overflow-y-auto rounded-lg bg-popover p-3 text-sm font-normal text-popover-foreground shadow-md ring-1 ring-foreground/10 popup-motion"
        >
          <blockquote className="border-l-2 pl-2 whitespace-pre-wrap text-muted-foreground wrap-anywhere">
            {quote.text}
          </blockquote>
          {quote.comment !== "" && (
            <p className="whitespace-pre-wrap wrap-anywhere">{quote.comment}</p>
          )}
        </HoverCardContent>
      </HoverCard>
      {props.children}
    </span>
  )
}

export function WrittenQuote(props: {
  quote: Quote
  onComment: (comment: string) => void
  messageBox: () => HTMLElement
}) {
  const { quote } = props
  const send = use(SendMessage)
  const [draft, setDraft] = useState<string | null>(null)
  const label = quote.comment === "" ? "Add a comment to this quote" : "Edit this quote's comment"
  const Icon = quote.comment === "" ? MessageSquarePlus : PenLine

  const save = (comment: string) => {
    props.onComment(comment)
    setDraft(null)
  }

  return (
    <QuoteChip quote={quote} className="bg-muted">
      <Popover
        open={draft !== null}
        dismissible={draft === null || draft === quote.comment}
        onOpenChange={(open, details) => {
          if (!open && details.reason === "window-blur") details.cancel()
          else setDraft(open ? quote.comment : null)
        }}
      >
        <PopoverTrigger
          render={
            <Button
              variant="bare"
              aria-label={label}
              className="self-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
          }
        >
          <Icon aria-hidden className="size-3" />
        </PopoverTrigger>
        <PopoverContent
          aria-label="Quote"
          side="top"
          collisionPadding={8}
          finalFocus={props.messageBox}
          className="w-80 p-3"
        >
          <QuoteComment
            text={quote.text}
            draft={draft ?? quote.comment}
            onDraftChange={setDraft}
            saveLabel="Save"
            onSave={save}
            onSend={(comment) => {
              save(comment)
              props.messageBox().focus()
              send()
            }}
            onCancel={() => setDraft(null)}
          />
        </PopoverContent>
      </Popover>
    </QuoteChip>
  )
}
