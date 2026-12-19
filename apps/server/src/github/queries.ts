import { Schema } from "effect"
import { GitHubAuthor } from "./author"
import { AddedDraft, DraftState } from "./drafts"
import { ReviewThreadResolution } from "./comments"
import { GitHubReactionGroups, REACTION_GROUPS, ReactionMutationPayload } from "./reactions"
import { AddedReply } from "./replies"
import { MergingRepositoryFields } from "./merging"
import { PULL_REQUEST_STATUS_FIELDS, PullRequestStatusFields } from "./pullRequestStatus"
import {
  RepositoryPullRequestsData,
  SearchPullRequestsData,
  PullRequestAttentionData,
  PullRequestObservationsData,
  ReviewRequestsConnection,
  SubscribedPullRequestsData,
} from "./repositoryPullRequests"

export interface GraphQLBody<Data> {
  readonly data?: Data | null | undefined
  readonly errors?: ReadonlyArray<GraphQLError> | undefined
}

export interface GraphQLError {
  readonly type?: string | undefined
  readonly message: string
}

const GraphQLResponse = <A extends Schema.Top>(data: A) =>
  Schema.Struct({
    data: Schema.optional(Schema.NullOr(data)),
    errors: Schema.optional(
      Schema.Array(Schema.Struct({ type: Schema.optional(Schema.String), message: Schema.String })),
    ),
  })

export const PULL_REQUEST_QUERY = `query PullRequest($owner: String!, $name: String!, $number: Int!) {
  viewer { login avatarUrl(size: 48) }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      repository {
        owner { login }
        name
      }
      number
      url
      title
      author { login }
      baseRefName
      headRefName
      baseRefOid
      headRefOid
      updatedAt
      bodyHTML
      ${REACTION_GROUPS}
      viewerDidAuthor
      ${PULL_REQUEST_STATUS_FIELDS}
    }
  }
}`

export const PULL_REQUEST_REVISION_QUERY = `query PullRequestRevision($id: ID!) {
  node(id: $id) {
    ... on PullRequest { baseRefOid headRefOid updatedAt reviews(states: PENDING, first: 1) { nodes { id } } }
  }
}`

export const PULL_REQUEST_STATUS_QUERY = `query PullRequestStatus($id: ID!) {
  node(id: $id) {
    ... on PullRequest {
      baseRefOid headRefOid updatedAt
      ${PULL_REQUEST_STATUS_FIELDS}
    }
  }
}`

export const TOUR_INPUT_QUERY = `query TourInput($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { id title body baseRefOid headRefOid }
  }
}`

export const TourInputResponse = GraphQLResponse(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            id: Schema.String,
            title: Schema.String,
            body: Schema.String,
            baseRefOid: Schema.String,
            headRefOid: Schema.String,
          }),
        ),
      }),
    ),
  }),
)

export const FILE_CONTENTS_QUERY = `query FileContents($owner: String!, $name: String!, $expression: String!) {
  repository(owner: $owner, name: $name) {
    object(expression: $expression) {
      __typename
      ... on Blob { isBinary isTruncated text }
    }
  }
}`

export const ConnectionPageResponse = <A extends Schema.Top>(node: A) =>
  GraphQLResponse(
    Schema.Struct({
      node: Schema.NullOr(
        Schema.Struct({
          connection: Schema.Struct({
            pageInfo: Schema.Struct({
              hasNextPage: Schema.Boolean,
              endCursor: Schema.NullOr(Schema.String),
            }),
            nodes: Schema.Array(node),
          }),
        }),
      ),
    }),
  )

const PullRequestData = Schema.Struct({
  viewer: Schema.Struct({ login: Schema.String, avatarUrl: Schema.String }),
  repository: Schema.NullOr(
    Schema.Struct({
      pullRequest: Schema.NullOr(
        Schema.Struct({
          ...PullRequestStatusFields,
          id: Schema.String,
          repository: Schema.Struct({
            owner: Schema.Struct({ login: Schema.String }),
            name: Schema.String,
            ...MergingRepositoryFields,
          }),
          number: Schema.Number,
          url: Schema.String,
          title: Schema.String,
          author: GitHubAuthor,
          baseRefName: Schema.String,
          headRefName: Schema.String,
          baseRefOid: Schema.String,
          headRefOid: Schema.String,
          updatedAt: Schema.DateTimeUtcFromString,
          bodyHTML: Schema.String,
          reactionGroups: Schema.NullOr(GitHubReactionGroups),
          viewerDidAuthor: Schema.Boolean,
        }),
      ),
    }),
  ),
})

export const PullRequestResponse = GraphQLResponse(PullRequestData)

export const PullRequestRevisionResponse = GraphQLResponse(
  Schema.Struct({
    node: Schema.NullOr(
      Schema.Struct({
        baseRefOid: Schema.String,
        headRefOid: Schema.String,
        updatedAt: Schema.DateTimeUtcFromString,
        reviews: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ id: Schema.String })) }),
      }),
    ),
  }),
)

export const PullRequestStatusResponse = GraphQLResponse(
  Schema.Struct({
    node: Schema.NullOr(
      Schema.Struct({
        ...PullRequestStatusFields,
        baseRefOid: Schema.String,
        headRefOid: Schema.String,
        updatedAt: Schema.DateTimeUtcFromString,
      }),
    ),
  }),
)

export const FileContentsResponse = GraphQLResponse(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        object: Schema.NullOr(
          Schema.Union([
            Schema.Struct({
              __typename: Schema.Literal("Blob"),
              isBinary: Schema.NullOr(Schema.Boolean),
              isTruncated: Schema.Boolean,
              text: Schema.NullOr(Schema.String),
            }),
            Schema.Struct({ __typename: Schema.Literals(["Tree", "Commit", "Tag"]) }),
          ]),
        ),
      }),
    ),
  }),
)

export const RepositoryPullRequestsResponse = GraphQLResponse(RepositoryPullRequestsData)

export const SearchPullRequestsResponse = GraphQLResponse(SearchPullRequestsData)

export const PullRequestObservationsResponse = GraphQLResponse(PullRequestObservationsData)

export const PullRequestAttentionResponse = GraphQLResponse(PullRequestAttentionData)

export const SubscribedPullRequestsResponse = GraphQLResponse(SubscribedPullRequestsData)

export const ReviewRequestsResponse = GraphQLResponse(
  Schema.Struct({
    node: Schema.NullOr(Schema.Struct({ connection: ReviewRequestsConnection })),
  }),
)

export const AddDraftResponse = GraphQLResponse(AddedDraft)

export const DraftStateResponse = GraphQLResponse(DraftState)

export const AddReplyResponse = GraphQLResponse(AddedReply)

export const ReviewThreadResolutionResponse = GraphQLResponse(ReviewThreadResolution)

export const ReactionMutationResponse = GraphQLResponse(ReactionMutationPayload)

export const MutationResponse = GraphQLResponse(Schema.Record(Schema.String, Schema.Unknown))

export const REPOSITORY_DEFAULT_BRANCH_QUERY = `query RepositoryDefaultBranch($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
  }
}`

export const RepositoryDefaultBranchResponse = GraphQLResponse(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        defaultBranchRef: Schema.NullOr(Schema.Struct({ name: Schema.String })),
      }),
    ),
  }),
)

export const REPOSITORY_BRANCHES_QUERY = `query RepositoryBranches($owner: String!, $name: String!, $query: String, $after: String) {
  repository(owner: $owner, name: $name) {
    refs(refPrefix: "refs/heads/", query: $query, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { name }
    }
  }
}`

export const RepositoryBranchesResponse = GraphQLResponse(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        refs: Schema.Struct({
          pageInfo: Schema.Struct({
            hasNextPage: Schema.Boolean,
            endCursor: Schema.NullOr(Schema.String),
          }),
          nodes: Schema.Array(Schema.Struct({ name: Schema.String })),
        }),
      }),
    ),
  }),
)

export const COMMIT_AT_REVISION_QUERY = `query CommitAtRevision($owner: String!, $name: String!, $revision: String!) {
  repository(owner: $owner, name: $name) {
    object(expression: $revision) {
      __typename
      ... on Commit { oid }
      ... on Tag { target { __typename ... on Commit { oid } } }
    }
  }
}`

const CommitOid = Schema.Struct({ __typename: Schema.Literal("Commit"), oid: Schema.String })

const OtherObject = Schema.Struct({ __typename: Schema.String })

export const CommitAtRevisionResponse = GraphQLResponse(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        object: Schema.NullOr(
          Schema.Union([
            CommitOid,
            Schema.Struct({
              __typename: Schema.Literal("Tag"),
              target: Schema.Union([CommitOid, OtherObject]),
            }),
            OtherObject,
          ]),
        ),
      }),
    ),
  }),
)
