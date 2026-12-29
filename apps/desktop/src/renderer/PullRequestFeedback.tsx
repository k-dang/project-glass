import type { PullRequestWorkspace } from "@glass/contracts"
import { Array as Arr, DateTime, Predicate } from "effect"
import { ReviewThread } from "./ReviewThreads"
import { TimelineEntry, TimelineSection } from "./Timeline"
import type { WorkspaceFeedback } from "./workspaceFeedback"

const feedbackOf = (workspace: PullRequestWorkspace) => {
  const { timeline, lineReviewThreads, outdatedReviewThreads } = workspace

  return Arr.sortWith(
    [
      ...timeline.map((item) => ({
        type: "timeline" as const,
        item,
        startedAt: Predicate.isTagged(item, "Review") ? item.submittedAt : item.createdAt,
      })),
      ...[...lineReviewThreads, ...outdatedReviewThreads].map((reviewThread) => ({
        type: "reviewThread" as const,
        reviewThread,
        startedAt: reviewThread.comments[0].createdAt,
      })),
    ],
    ({ startedAt }) => startedAt,
    DateTime.Order,
  )
}

export function PullRequestFeedback(props: {
  workspace: PullRequestWorkspace
  feedback: Pick<WorkspaceFeedback, "replies" | "resolutions" | "reactions">
}) {
  const { replies, resolutions, reactions } = props.feedback
  const entries = feedbackOf(props.workspace)

  if (entries.length === 0) return null

  return (
    <TimelineSection>
      {entries.map((entry) =>
        entry.type === "timeline" ? (
          <TimelineEntry key={entry.item.id} item={entry.item} reactions={reactions} />
        ) : (
          <li key={entry.reviewThread.id}>
            <ReviewThread
              reviewThread={entry.reviewThread}
              replies={replies}
              resolutions={resolutions}
              reactions={reactions}
              showPath
            />
          </li>
        ),
      )}
    </TimelineSection>
  )
}
