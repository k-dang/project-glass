import type { PullRequest } from "@glass/contracts"
import { DescriptionBody } from "./GitHubHtml"
import { ReactionsRow } from "./Reactions"
import type { Reactions } from "./workspaceFeedback"

export function PullRequestDescription(props: { pullRequest: PullRequest; reactions: Reactions }) {
  const { pullRequest } = props

  return (
    <div className="flex flex-col gap-3">
      <DescriptionBody html={pullRequest.descriptionHtml} />
      <ReactionsRow
        store={props.reactions}
        subjectId={pullRequest.id}
        reactions={pullRequest.descriptionReactions}
        subjectName="the description"
      />
    </div>
  )
}
