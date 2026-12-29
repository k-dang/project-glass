import type { PullRequestRef, Review, ReviewState, TimelineItem } from "@glass/contracts"
import { Predicate } from "effect"
import type { ReactNode } from "react"
import { cn } from "cn"
import { CircleCheck, FileDiff, type LucideIcon, MessageSquare, Undo2 } from "lucide-react"
import { GitHubHtml } from "./GitHubHtml"
import { QuoteTimelineItem } from "./QuoteInChat"
import { AuthorAvatar, Comment, Time } from "./ReviewThreads"
import type { Reactions } from "./workspaceFeedback"

const states: Record<
  ReviewState,
  { readonly verb: string; readonly icon: LucideIcon; readonly className: string }
> = {
  comment: { verb: "reviewed", icon: MessageSquare, className: "text-muted-foreground" },
  approve: { verb: "approved these changes", icon: CircleCheck, className: "text-added" },
  "request-changes": {
    verb: "requested changes",
    icon: FileDiff,
    className: "text-deleted",
  },
  dismissed: { verb: "had a review dismissed", icon: Undo2, className: "text-muted-foreground" },
}

function ReviewEntry(props: { review: Review; aside: ReactNode }) {
  const { author, avatarUrl, state, bodyHtml, submittedAt } = props.review
  const { verb, icon: Icon, className } = states[state]

  return (
    <li className="overflow-hidden rounded-lg border">
      <header className="flex items-center gap-3 px-4 py-3 text-sm">
        <AuthorAvatar author={author} avatarUrl={avatarUrl} />
        <div className="flex items-center gap-2 in-data-pr-pane:flex-1 in-data-pr-pane:flex-wrap in-data-pr-pane:gap-y-0">
          <span className="font-medium">{author}</span>
          <span className="flex items-center gap-1">
            <Icon className={cn("size-4 shrink-0", className)} aria-hidden />
            {verb}
          </span>
          <Time time={submittedAt} />
          {props.aside}
        </div>
      </header>
      {bodyHtml !== "" && <GitHubHtml html={bodyHtml} className="border-t px-4 py-3 text-sm" />}
    </li>
  )
}

export function TimelineEntry(props: {
  item: TimelineItem
  reactions: Reactions
  quoteFrom?: PullRequestRef | undefined
}) {
  const { item, quoteFrom } = props

  const aside = quoteFrom !== undefined && <QuoteTimelineItem pullRequest={quoteFrom} item={item} />

  return Predicate.isTagged(item, "Review") ? (
    <ReviewEntry review={item} aside={aside} />
  ) : (
    <li className="rounded-lg border px-4 py-3">
      <Comment comment={item} reactions={props.reactions} aside={aside} />
    </li>
  )
}

export function TimelineSection(props: { children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold">Comments and Reviews</h2>
      <ol className="flex flex-col gap-3">{props.children}</ol>
    </section>
  )
}

export function Timeline(props: { items: ReadonlyArray<TimelineItem>; reactions: Reactions }) {
  if (props.items.length === 0) return null

  return (
    <TimelineSection>
      {props.items.map((item) => (
        <TimelineEntry key={item.id} item={item} reactions={props.reactions} />
      ))}
    </TimelineSection>
  )
}
