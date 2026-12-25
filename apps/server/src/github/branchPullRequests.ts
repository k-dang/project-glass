import {
  type FollowedRepository,
  PullRequestClosed,
  type PullRequestEnded,
  PullRequestMerged,
  PullRequestRef,
} from "@glass/contracts"
import { type DateTime, Schema } from "effect"
import { aliasedLookup } from "./aliasedLookups"

export interface Branch {
  readonly repository: FollowedRepository
  readonly branch: string
}

export interface EndedPullRequest {
  readonly ref: PullRequestRef
  readonly url: string
  readonly title: string
  readonly state: PullRequestEnded
  readonly createdAt: DateTime.Utc
  readonly viewerIsAuthor: boolean
}

const endedFields = {
  number: Schema.Int,
  url: Schema.String,
  title: Schema.String,
  isCrossRepository: Schema.Boolean,
  createdAt: Schema.DateTimeUtcFromString,
  viewerDidAuthor: Schema.Boolean,
}

const GitHubEndedPullRequest = Schema.Union([
  Schema.Struct({
    ...endedFields,
    state: Schema.Literal("MERGED"),
    mergedAt: Schema.DateTimeUtcFromString,
    headRefOid: Schema.String,
  }),
  Schema.Struct({
    ...endedFields,
    state: Schema.Literal("CLOSED"),
    closedAt: Schema.DateTimeUtcFromString,
  }),
])

export interface OpenPullRequest {
  readonly number: number
  readonly updatedAt: DateTime.Utc
}

const byBranch = {
  batchSize: 50,
  declarations: (index: number) =>
    `$owner${index}: String!, $name${index}: String!, $branch${index}: String!`,
  variables: ({ repository, branch }: Branch, index: number) =>
    [
      [`owner${index}`, repository.owner],
      [`name${index}`, repository.repo],
      [`branch${index}`, branch],
    ] as const,
}

export const OpenBranchPullRequests = aliasedLookup({
  ...byBranch,
  name: "OpenBranchPullRequests",
  selection: (index) =>
    `repository(owner: $owner${index}, name: $name${index}) { pullRequests(headRefName: $branch${index}, states: OPEN, first: 10) { nodes { ...OpenPullRequest } } }`,
  fragment: `fragment OpenPullRequest on PullRequest { number updatedAt isCrossRepository }`,
  answer: Schema.Struct({
    pullRequests: Schema.Struct({
      nodes: Schema.Array(
        Schema.Struct({
          number: Schema.Int,
          updatedAt: Schema.DateTimeUtcFromString,
          isCrossRepository: Schema.Boolean,
        }),
      ),
    }),
  }),
  decode: ({ pullRequests }): ReadonlyArray<OpenPullRequest> =>
    pullRequests.nodes.filter((pr) => !pr.isCrossRepository),
})

export const EndedBranchPullRequests = aliasedLookup({
  ...byBranch,
  name: "EndedBranchPullRequests",
  selection: (index) =>
    `repository(owner: $owner${index}, name: $name${index}) { pullRequests(headRefName: $branch${index}, states: [MERGED, CLOSED], first: 10, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ...EndedPullRequest } } }`,
  fragment: `fragment EndedPullRequest on PullRequest {
  number url title state isCrossRepository createdAt viewerDidAuthor mergedAt closedAt headRefOid
}`,
  answer: Schema.Struct({
    pullRequests: Schema.Struct({ nodes: Schema.Array(GitHubEndedPullRequest) }),
  }),
  decode: ({ pullRequests }, { repository }): ReadonlyArray<EndedPullRequest> =>
    pullRequests.nodes
      .filter((pr) => !pr.isCrossRepository)
      .map((node) => ({
        ref: new PullRequestRef({
          owner: repository.owner,
          repo: repository.repo,
          number: node.number,
        }),
        url: node.url,
        title: node.title,
        createdAt: node.createdAt,
        viewerIsAuthor: node.viewerDidAuthor,
        state:
          node.state === "MERGED"
            ? PullRequestMerged.make({ mergedAt: node.mergedAt, head: node.headRefOid })
            : PullRequestClosed.make({ closedAt: node.closedAt }),
      })),
})
