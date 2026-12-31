import { type Event, type UpdatedSubscription, referenceText } from "@glass/contracts"
import { Match } from "effect"
import { Bell } from "lucide-react"
import { Message, MessageContent } from "@/components/ui/message"
import { firstLine } from "./firstLine"
import { plural } from "./plural"

export const eventText = (event: Event) =>
  Match.valueTags(event, {
    ChecksPassed: ({ head }) => `checks passed on ${head.slice(0, 7)}`,
    ChecksFailed: ({ checks }) => plural(checks.length, "check failed", "checks failed"),
    ReviewFeedback: ({ reviewThreads }) =>
      plural(
        reviewThreads.length,
        "Review thread waits for a reply",
        "Review threads wait for a reply",
      ),
    UserComment: () => "you commented",
    ChangesRequested: ({ reviewers }) => `${reviewers.join(", ")} requested changes`,
    MergeConflict: () => "a merge conflict",
    MergeConflictCleared: () => "merge conflict cleared",
    PullRequestMerged: () => "merged",
    PullRequestClosed: () => "closed",
    ThreadFinished: () => "finished",
    ThreadFailed: () => "failed",
    ThreadAsked: () => "asks a Question",
    ThreadWaiting: () => "is waiting on you",
    ThreadPullRequestMerged: ({ pullRequest }) => `${referenceText(pullRequest)} merged`,
    ThreadPullRequestClosed: ({ pullRequest }) => `${referenceText(pullRequest)} closed`,
    AgentReviewFinished: () => "finished",
    AgentReviewFailed: () => "failed",
    ScheduleDue: ({ late }) => (late ? "came due late" : "came due"),
  })

export const subjectText = ({ subject, note, events }: UpdatedSubscription) =>
  Match.valueTags(subject, {
    PullRequest: ({ pullRequest }) => referenceText(pullRequest),
    AgentReview: ({ pullRequest }) => `Agent review on ${referenceText(pullRequest)}`,
    Thread: () =>
      events.flatMap(({ event }) => ("name" in event ? [event.name] : [])).at(-1) ?? "A Thread",
    Schedule: () => firstLine(note),
  })

export const eventsText = ({ events, gaveUp }: UpdatedSubscription) =>
  [...new Set(events.map(({ event }) => eventText(event))), ...(gaveUp ? [GAVE_UP_TEXT] : [])].join(
    ", ",
  )

export const GAVE_UP_TEXT = "stopped following after too many Updates in a row"

export function UpdateMessage(props: { subscriptions: ReadonlyArray<UpdatedSubscription> }) {
  return (
    <Message align="end">
      <MessageContent>
        <ul
          aria-label="Update from Glass"
          className="flex flex-col gap-1 self-end text-sm text-muted-foreground"
        >
          {props.subscriptions.map((updated) => (
            <li key={updated.subscriptionId} className="flex items-center gap-1.5">
              <Bell aria-hidden className="size-3.5 shrink-0" />
              <span>
                {subjectText(updated)}: {eventsText(updated)}
              </span>
            </li>
          ))}
        </ul>
      </MessageContent>
    </Message>
  )
}
