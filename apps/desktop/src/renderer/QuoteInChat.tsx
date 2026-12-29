import { RegistryContext } from "@effect/atom-react"
import {
  LineReviewThread,
  mentionLink,
  type OutdatedReviewThread,
  type PublishedComment,
  type PullRequestRef,
  type QuotedComment,
  type TimelineItem,
} from "@glass/contracts"
import { Array as Arr, Predicate, Schema } from "effect"
import { MessageSquarePlus, Wrench } from "lucide-react"
import { use } from "react"
import { Button } from "@/components/ui/button"
import { commentText } from "./commentText"
import { addToUnsent } from "./composer"
import { useThreadAtoms } from "./thread"

const texts = new WeakMap<TimelineItem, string>()

const textOf = (item: TimelineItem) => {
  const text = texts.get(item) ?? commentText(item.body)
  texts.set(item, text)

  return text
}

function QuoteInChat(props: {
  pullRequest: PullRequestRef
  place: QuotedComment["place"]
  items: Arr.NonEmptyReadonlyArray<TimelineItem>
  name: string
  canFix: boolean
}) {
  const { pullRequest, place, items, name } = props
  const registry = use(RegistryContext)
  const composer = useThreadAtoms()

  const comments = items.flatMap((item) => {
    const text = textOf(item)

    return text === "" ? [] : [{ author: item.author, text }]
  })

  if (!Arr.isArrayNonEmpty(comments)) return null

  const link = () =>
    mentionLink({ kind: "comment", quoted: { pullRequest, url: items[0].url, place, comments } })

  const fix = () =>
    `Check ${link()} against the code. If it's real, get it fixed on its PR. If it isn't, explain why.`

  return (
    <div className="ml-auto flex shrink-0 items-center gap-1 self-center">
      <Button
        variant="ghost"
        size="xs"
        aria-label={`Add to chat: ${name}`}
        onClick={() => void addToUnsent(registry, composer, link())}
      >
        <MessageSquarePlus data-icon="inline-start" aria-hidden />
        Add to chat
      </Button>
      {props.canFix && (
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Fix: ${name}`}
          onClick={() => void addToUnsent(registry, composer, fix(), "\n")}
        >
          <Wrench data-icon="inline-start" aria-hidden />
          Fix
        </Button>
      )}
    </div>
  )
}

export function QuoteTimelineItem(props: { pullRequest: PullRequestRef; item: TimelineItem }) {
  const { item } = props
  const isReview = Predicate.isTagged(item, "Review")

  return (
    <QuoteInChat
      pullRequest={props.pullRequest}
      place={null}
      items={[item]}
      name={`${item.author}'s ${isReview ? "review" : "comment"}`}
      canFix={isReview && item.state !== "approve"}
    />
  )
}

const isLineReviewThread = Schema.is(LineReviewThread)

const placeOf = (reviewThread: LineReviewThread | OutdatedReviewThread): QuotedComment["place"] => {
  const { path } = reviewThread

  if (isLineReviewThread(reviewThread))
    return { path, line: reviewThread.line, lineIn: reviewThread.side }

  return reviewThread.originalLine === "whole-file"
    ? { path, line: null }
    : { path, line: reviewThread.originalLine, lineIn: "outdated" }
}

export function QuoteReviewThread(props: {
  pullRequest: PullRequestRef
  reviewThread: LineReviewThread | OutdatedReviewThread
  published: ReadonlyArray<PublishedComment>
  name: string
  resolved: boolean
}) {
  const { reviewThread } = props

  return (
    <QuoteInChat
      pullRequest={props.pullRequest}
      place={placeOf(reviewThread)}
      items={[...reviewThread.comments, ...props.published]}
      name={`Review thread on ${props.name}`}
      canFix={!props.resolved}
    />
  )
}
