import { useAtomSet } from "@effect/atom-react"
import type { Quote } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { TextQuote } from "lucide-react"
import { use, useState } from "react"
import { Button } from "@/components/ui/button"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { quoteExcerpt } from "./MentionChip"
import { QuoteComment } from "./QuoteComment"
import { Sought, soughtAtom } from "./sought"
import { ThreadAtomsContext } from "./thread"

export const CHIP =
  "inline-flex max-w-full items-baseline gap-1 rounded-sm px-1 align-bottom font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"

const chipName = ({ text, comment }: Quote) =>
  `Quote: ${quoteExcerpt(text)}${comment === "" ? "" : `, comment: ${quoteExcerpt(comment)}`}`

function ChipContent({ quote }: { quote: Quote }) {
  return (
    <>
      <TextQuote aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground" />
      <span
        className={cn(
          "truncate",
          quote.comment === "" ? "max-w-64" : "max-w-40 font-normal text-muted-foreground",
        )}
      >
        {quoteExcerpt(quote.text)}
      </span>
      {quote.comment !== "" && (
        <span className="max-w-64 truncate">{quoteExcerpt(quote.comment)}</span>
      )}
    </>
  )
}

export function QuotedText(props: { text: string; className?: string }) {
  return (
    <blockquote
      className={cn(
        "border-l-2 pl-2 whitespace-pre-wrap text-muted-foreground wrap-anywhere",
        props.className,
      )}
    >
      {props.text}
    </blockquote>
  )
}

const CARD_CONTEXT_LENGTH = 32

function CardPassage({ quote }: { quote: Quote }) {
  const before = Array.from(quote.before)
  const after = Array.from(quote.after)

  return (
    <span className="line-clamp-2">
      {before.length > CARD_CONTEXT_LENGTH && "…"}
      {before.slice(-CARD_CONTEXT_LENGTH).join("")}
      <mark className="bg-foreground/10 box-decoration-clone text-foreground">{quote.text}</mark>
      {after.slice(0, CARD_CONTEXT_LENGTH).join("")}
      {after.length > CARD_CONTEXT_LENGTH && "…"}
    </span>
  )
}

export function QuoteCard({ quote }: { quote: Quote }) {
  const here = use(ThreadAtomsContext)?.composerKey === quote.threadId
  const seek = useAtomSet(soughtAtom(quote.threadId))

  return (
    <div className="my-1.5 first:mt-0 last:mb-0">
      <HoverCard delay={400}>
        <HoverCardTrigger
          render={
            <Link
              to="/threads/$threadId"
              params={{ threadId: quote.threadId }}
              draggable={false}
              aria-label={`Quote: ${quoteExcerpt(quote.text)}`}
              className="block rounded-md bg-background/70 px-2.5 py-1.5 whitespace-normal text-muted-foreground wrap-anywhere outline-none hover:bg-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              onClick={(event) => {
                if (here) event.preventDefault()
                seek(Sought.Quote({ quote }))
              }}
            />
          }
        >
          <CardPassage quote={quote} />
        </HoverCardTrigger>
        <HoverCardContent side="top" className="max-h-72 overflow-y-auto">
          <QuotedText text={quote.text} />
        </HoverCardContent>
      </HoverCard>
      {quote.comment !== "" && <p className="mt-1.5">{quote.comment}</p>}
    </div>
  )
}

export function WrittenQuote(props: {
  quote: Quote
  onComment: (comment: string) => void
  messageBox: () => HTMLElement
}) {
  const { quote } = props
  const [draft, setDraft] = useState<string | null>(null)

  const save = (comment: string) => {
    props.onComment(comment)
    setDraft(null)
  }

  return (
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
            aria-label={chipName(quote)}
            className={cn(CHIP, "cursor-pointer bg-muted hover:bg-accent aria-expanded:bg-accent")}
          />
        }
      >
        <ChipContent quote={quote} />
      </PopoverTrigger>
      <PopoverContent
        aria-label="Quote"
        side="top"
        align="start"
        collisionPadding={8}
        finalFocus={props.messageBox}
        className="w-80 p-3"
      >
        <QuotedText text={quote.text} className="max-h-32 shrink-0 overflow-y-auto text-xs" />
        <QuoteComment
          draft={draft ?? quote.comment}
          onDraftChange={setDraft}
          onSave={save}
          onSend={(comment) => {
            save(comment)
            props.messageBox().focus()
            props.messageBox().closest("form")?.requestSubmit()
          }}
          onCancel={() => setDraft(null)}
        />
      </PopoverContent>
    </Popover>
  )
}
