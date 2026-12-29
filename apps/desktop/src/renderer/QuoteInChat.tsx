import { RegistryContext } from "@effect/atom-react"
import {
  mentionLink,
  type PublishedComment,
  type PullRequestRef,
  type QuotedComment,
  type Review,
} from "@glass/contracts"
import { Predicate } from "effect"
import { MessageSquarePlus, Wrench } from "lucide-react"
import { use } from "react"
import { Button } from "@/components/ui/button"
import { addToUnsent } from "./composer"
import { useThreadAtoms } from "./thread"

const CODE_OR_HIDDEN = /(```[\s\S]*?```|`[^`\n]*`)|<!--[\s\S]*?(?:-->|$)/g

export const visibleText = (body: string) => body.replaceAll(CODE_OR_HIDDEN, "$1").trim()

export function QuoteInChat(props: {
  pullRequest: PullRequestRef
  item: PublishedComment | Review
}) {
  const { item } = props
  const { author, body, url } = item
  const registry = use(RegistryContext)
  const composer = useThreadAtoms()
  const text = visibleText(body)

  if (text === "") return null

  const quoted: QuotedComment = {
    pullRequest: props.pullRequest,
    url,
    place: null,
    comments: [{ author, text }],
  }

  const link = mentionLink({ kind: "comment", quoted })
  const isReview = Predicate.isTagged(item, "Review")
  const canFix = isReview && item.state !== "approve"
  const name = `${author}'s ${isReview ? "review" : "comment"}`

  const fix = `Check ${link} against the code. If it's real, get it fixed on its PR. If it isn't, explain why.`

  return (
    <div className="ml-auto flex shrink-0 items-center gap-1 self-center">
      <Button
        variant="ghost"
        size="xs"
        aria-label={`Add to chat: ${name}`}
        onClick={() => void addToUnsent(registry, composer, link)}
      >
        <MessageSquarePlus data-icon="inline-start" aria-hidden />
        Add to chat
      </Button>
      {canFix && (
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Fix: ${name}`}
          onClick={() => void addToUnsent(registry, composer, fix, "\n")}
        >
          <Wrench data-icon="inline-start" aria-hidden />
          Fix
        </Button>
      )}
    </div>
  )
}
