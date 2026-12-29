import { RegistryContext } from "@effect/atom-react"
import {
  mentionLink,
  type PullRequestRef,
  type QuotedComment,
  type TimelineItem,
} from "@glass/contracts"
import { Array as Arr, Predicate } from "effect"
import { MessageSquarePlus, Wrench } from "lucide-react"
import { use } from "react"
import { Button } from "@/components/ui/button"
import { commentText } from "./commentText"
import { addToUnsent } from "./composer"
import { useThreadAtoms } from "./thread"

export function QuoteInChat(props: {
  pullRequest: PullRequestRef
  place: QuotedComment["place"]
  items: Arr.NonEmptyReadonlyArray<TimelineItem>
  name: string
  canFix: boolean
}) {
  const { pullRequest, place, items, name } = props
  const registry = use(RegistryContext)
  const composer = useThreadAtoms()

  if (items.every(({ body }) => commentText(body) === "")) return null

  const add = (message: (link: string) => string, separator?: string) => {
    const comments = items
      .map(({ author, body }) => ({ author, text: commentText(body) }))
      .filter(({ text }) => text !== "")

    if (!Arr.isArrayNonEmpty(comments)) return

    const quoted = { pullRequest, url: items[0].url, place, comments }
    void addToUnsent(
      registry,
      composer,
      message(mentionLink({ kind: "comment", quoted })),
      separator,
    )
  }

  return (
    <div className="ml-auto flex shrink-0 items-center gap-2 self-center">
      <Button
        variant="outline"
        size="sm"
        aria-label={`Add to chat: ${name}`}
        onClick={() => add((link) => link)}
      >
        <MessageSquarePlus data-icon="inline-start" aria-hidden />
        Add to chat
      </Button>
      {props.canFix && (
        <Button
          variant="outline"
          size="sm"
          aria-label={`Fix: ${name}`}
          onClick={() =>
            add(
              (link) =>
                `Check ${link} against the code. If it's real, get it fixed on its PR, and keep the change focused. If it isn't, explain why.`,
              "\n",
            )
          }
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
