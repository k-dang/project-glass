import { type PullRequestWorkspace, timelineTime } from "@glass/contracts"
import { Array as Arr, DateTime } from "effect"
import { ReviewThread } from "./ReviewThreads"
import { TimelineEntry, TimelineSection } from "./Timeline"
import type { WorkspaceFeedback } from "./workspaceFeedback"

export function PullRequestFeedback(props: {
  workspace: PullRequestWorkspace
  feedback: WorkspaceFeedback
}) {
  const { timeline, lineReviewThreads, outdatedReviewThreads } = props.workspace
  const { replies, resolutions, reactions } = props.feedback

  const entries = [
    ...timeline.map((item) => ({
      startedAt: timelineTime(item),
      entry: <TimelineEntry key={item.id} item={item} reactions={reactions} />,
    })),
    ...[...lineReviewThreads, ...outdatedReviewThreads].map((reviewThread) => ({
      startedAt: reviewThread.comments[0].createdAt,
      entry: (
        <li key={reviewThread.id}>
          <ReviewThread
            reviewThread={reviewThread}
            replies={replies}
            resolutions={resolutions}
            reactions={reactions}
            showPath
          />
        </li>
      ),
    })),
  ]

  if (entries.length === 0) return null

  return (
    <TimelineSection>
      {Arr.sortWith(entries, ({ startedAt }) => startedAt, DateTime.Order).map(
        ({ entry }) => entry,
      )}
    </TimelineSection>
  )
}
