import { type QuotedComment, referenceText } from "@glass/contracts"
import { cn } from "cn"
import { MessageSquareQuote } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { quoteExcerpt } from "./MentionChip"
import { pathLineName } from "./ReviewThreads"
import { CHIP, QuotedText } from "./QuoteChip"

const chipName = ({ comments: [{ author, text }] }: QuotedComment) =>
  `Comment by ${author}: ${quoteExcerpt(text)}`

function ChipContent({ quoted }: { quoted: QuotedComment }) {
  const [{ author, text }] = quoted.comments

  return (
    <>
      <MessageSquareQuote
        aria-hidden
        className="size-3.5 shrink-0 self-center text-muted-foreground"
      />
      <span className="max-w-32 shrink-0 truncate font-normal text-muted-foreground">{author}</span>
      <span className="max-w-64 truncate">{quoteExcerpt(text)}</span>
    </>
  )
}

const placeText = (place: NonNullable<QuotedComment["place"]>) => {
  if (place.line === null) return place.path

  return place.lineIn === "outdated"
    ? `${place.path}:${place.line} (outdated)`
    : pathLineName(place.path, place.lineIn, place.line)
}

function CommentDetails({ quoted }: { quoted: QuotedComment }) {
  const { pullRequest, place, comments } = quoted

  return (
    <>
      <p className="text-xs text-muted-foreground wrap-anywhere">
        {referenceText(pullRequest)}
        {place !== null && ` · ${placeText(place)}`}
      </p>
      {comments.map(({ author, text }, index) => (
        <div key={index} className="flex flex-col gap-1">
          <span className="font-medium">{author}</span>
          <QuotedText text={text} />
        </div>
      ))}
    </>
  )
}

export function CommentChip({ quoted }: { quoted: QuotedComment }) {
  return (
    <HoverCard delay={400}>
      <HoverCardTrigger
        render={
          <a
            href={quoted.url}
            target="_blank"
            rel="noreferrer"
            draggable={false}
            aria-label={chipName(quoted)}
            className={cn(CHIP, "bg-background/70 hover:underline")}
          />
        }
      >
        <ChipContent quoted={quoted} />
      </HoverCardTrigger>
      <HoverCardContent side="top" className="flex max-h-72 flex-col gap-2 overflow-y-auto">
        <CommentDetails quoted={quoted} />
      </HoverCardContent>
    </HoverCard>
  )
}

export function WrittenComment(props: {
  quoted: QuotedComment
  onRemove: () => void
  messageBox: () => HTMLElement
}) {
  const { quoted } = props
  const [open, setOpen] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="bare"
            aria-label={chipName(quoted)}
            className={cn(CHIP, "cursor-pointer bg-muted hover:bg-accent aria-expanded:bg-accent")}
          />
        }
      >
        <ChipContent quoted={quoted} />
      </PopoverTrigger>
      <PopoverContent
        aria-label="Comment"
        side="top"
        align="start"
        collisionPadding={8}
        finalFocus={props.messageBox}
        className="flex w-96 flex-col gap-2 p-3 font-sans text-sm"
      >
        <div className="flex max-h-60 flex-col gap-2 overflow-y-auto">
          <CommentDetails quoted={quoted} />
        </div>
        <div className="flex items-center justify-between">
          <a
            href={quoted.url}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-muted-foreground hover:underline"
          >
            Open on GitHub
          </a>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              props.onRemove()
              props.messageBox().focus()
            }}
          >
            Remove
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
