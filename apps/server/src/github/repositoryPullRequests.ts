import {
  Check,
  type Checks,
  type FollowedRepository,
  PullRequestRef,
  UserCommentEvent,
  WaitingReviewThread,
} from "@glass/contracts"
import { Array as Arr, DateTime, Effect, Schema, Struct } from "effect"
import { GitHubAuthor, login } from "./author"
import {
  CHECK_CONTEXTS_FIELDS,
  CheckContexts,
  checksOfCommits,
  checksOfRollup,
  StatusState,
} from "./checkContexts"

export const GitHubPullRequestState = Schema.Literals(["OPEN", "CLOSED", "MERGED"])

const CANDIDATE_FIELDS = `id number url title author { login } createdAt updatedAt headRefOid headRefName baseRefName isCrossRepository isDraft state viewerDidAuthor
  repository { owner { login } name }
  pendingReviews: reviews(states: PENDING, first: 1) { nodes { comments { totalCount } } }
  viewerSubmittedReviews: reviews(author: $viewerLogin, states: [APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED], first: 1) { nodes { id } }
  reviewRequests(first: 100) {
    pageInfo { hasNextPage endCursor }
    nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug organization { login } } } }
  }`

export const REPOSITORY_PULL_REQUESTS_QUERY = `query RepositoryPullRequests($owner: String!, $name: String!, $viewerLogin: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, orderBy: {field: UPDATED_AT, direction: DESC}, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ${CANDIDATE_FIELDS} }
    }
  }
}`

export const updatedSinceSearch = ({ owner, repo }: FollowedRepository, since: DateTime.Utc) =>
  `repo:${owner}/${repo} is:pr updated:>=${DateTime.formatIso(since)} sort:updated-desc`

export const SEARCH_PULL_REQUESTS_QUERY = `query SearchPullRequests($query: String!, $viewerLogin: String!, $after: String) {
  search(query: $query, type: ISSUE, first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { ${CANDIDATE_FIELDS} } }
  }
}`

export const PULL_REQUEST_OBSERVATIONS_QUERY = `query PullRequestObservations($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequest { id state isDraft headRefOid mergeable latestOpinionatedReviews(first: 100) { nodes { state } } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }
  }
}`

export const REVIEW_REQUESTS_QUERY = `query PullRequestReviewRequests($id: ID!, $after: String) {
  node(id: $id) { ... on PullRequest {
    connection: reviewRequests(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug organization { login } } } }
    }
  } }
}`

const PageInfo = Schema.Union([
  Schema.Struct({ hasNextPage: Schema.Literal(true), endCursor: Schema.NonEmptyString }),
  Schema.Struct({ hasNextPage: Schema.Literal(false), endCursor: Schema.NullOr(Schema.String) }),
])

export const ReviewRequest = Schema.Struct({
  requestedReviewer: Schema.NullOr(
    Schema.Union([
      Schema.Struct({ __typename: Schema.Literal("User"), login: Schema.NonEmptyString }),
      Schema.Struct({
        __typename: Schema.Literal("Team"),
        slug: Schema.NonEmptyString,
        organization: Schema.Struct({ login: Schema.NonEmptyString }),
      }),
      Schema.Struct({ __typename: Schema.Literals(["Bot", "Mannequin", "EnterpriseTeam"]) }),
    ]),
  ),
})

export const ReviewRequestsConnection = Schema.Struct({
  pageInfo: PageInfo,
  nodes: Schema.Array(ReviewRequest),
})

export interface ReviewRequestsPage {
  readonly users: ReadonlyArray<string>
  readonly teams: ReadonlyArray<string>
  readonly nextCursor: string | null
}

export const toReviewRequestsPage = (
  page: typeof ReviewRequestsConnection.Type,
): ReviewRequestsPage => {
  const users: Array<string> = []
  const teams: Array<string> = []

  for (const { requestedReviewer: reviewer } of page.nodes) {
    switch (reviewer?.__typename) {
      case "User":
        users.push(reviewer.login.toLowerCase())
        break
      case "Team":
        teams.push(`${reviewer.organization.login}/${reviewer.slug}`.toLowerCase())
        break
      default:
        break
    }
  }

  return { users, teams, nextCursor: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null }
}

export const ReviewState = Schema.Literals([
  "APPROVED",
  "CHANGES_REQUESTED",
  "COMMENTED",
  "DISMISSED",
  "PENDING",
])

const GitHubCandidate = Schema.Struct({
  id: Schema.String,
  number: Schema.Int,
  repository: Schema.Struct({
    owner: Schema.Struct({ login: Schema.String }),
    name: Schema.String,
  }),
  url: Schema.String,
  title: Schema.String,
  author: GitHubAuthor,
  createdAt: Schema.DateTimeUtcFromString,
  updatedAt: Schema.DateTimeUtcFromString,
  headRefOid: Schema.String,
  headRefName: Schema.String,
  baseRefName: Schema.String,
  isCrossRepository: Schema.Boolean,
  isDraft: Schema.Boolean,
  state: GitHubPullRequestState,
  viewerDidAuthor: Schema.Boolean,
  viewerSubmittedReviews: Schema.Struct({
    nodes: Schema.Array(Schema.Struct({ id: Schema.String })),
  }),
  pendingReviews: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        comments: Schema.Struct({ totalCount: Schema.Int }),
      }),
    ),
  }),
  reviewRequests: ReviewRequestsConnection,
})

export interface Candidate {
  readonly id: string
  readonly ref: PullRequestRef
  readonly url: string
  readonly title: string
  readonly author: string
  readonly isDraft: boolean
  readonly isOpen: boolean
  readonly createdAt: DateTime.Utc
  readonly updatedAt: DateTime.Utc
  readonly head: string
  readonly headBranch: string | null
  readonly baseBranch: string
  readonly viewerIsAuthor: boolean
  readonly viewerHasDrafts: boolean
  readonly viewerHasSubmittedReview: boolean
  readonly reviewRequests: ReviewRequestsPage
}

export interface CandidatesPage {
  readonly candidates: ReadonlyArray<Candidate>
  readonly nextCursor: string | null
}

const CandidatesConnection = Schema.Struct({
  pageInfo: PageInfo,
  nodes: Schema.Array(GitHubCandidate),
})

export const RepositoryPullRequestsData = Schema.Struct({
  repository: Schema.NullOr(Schema.Struct({ pullRequests: CandidatesConnection })),
})

export const SearchPullRequestsData = Schema.Struct({ search: CandidatesConnection })

const Mergeable = Schema.Literals(["MERGEABLE", "CONFLICTING", "UNKNOWN"])

const mergeConflictOf = ({ mergeable }: { readonly mergeable: typeof Mergeable.Type }) =>
  mergeable === "UNKNOWN" ? null : mergeable === "CONFLICTING"

export const PullRequestObservationsData = Schema.Struct({
  nodes: Schema.Array(
    Schema.NullOr(
      Schema.Struct({
        id: Schema.String,
        state: GitHubPullRequestState,
        isDraft: Schema.Boolean,
        headRefOid: Schema.String,
        mergeable: Mergeable,
        latestOpinionatedReviews: Schema.Struct({
          nodes: Schema.Array(Schema.Struct({ state: ReviewState })),
        }),
        commits: Schema.Struct({
          nodes: Schema.Array(
            Schema.Struct({
              commit: Schema.Struct({
                statusCheckRollup: Schema.NullOr(Schema.Struct({ state: StatusState })),
              }),
            }),
          ),
        }),
      }),
    ),
  ),
})

export interface PullRequestObservation {
  readonly isOpen: boolean
  readonly isDraft: boolean
  readonly head: string
  readonly checks: Checks
  readonly mergeConflict: boolean | null
  readonly changesRequested: boolean
}

export const toObservations = (
  data: typeof PullRequestObservationsData.Type,
): ReadonlyMap<string, PullRequestObservation> =>
  new Map(
    data.nodes.flatMap((node) =>
      node === null
        ? []
        : [
            [
              node.id,
              {
                isOpen: node.state === "OPEN",
                isDraft: node.isDraft,
                head: node.headRefOid,
                checks: checksOfRollup(node.commits.nodes[0]?.commit.statusCheckRollup),
                mergeConflict: mergeConflictOf(node),
                changesRequested: node.latestOpinionatedReviews.nodes.some(
                  ({ state }) => state === "CHANGES_REQUESTED",
                ),
              },
            ] as const,
          ],
    ),
  )

const MAX_THREAD_COMMENTS = 20

const MAX_COMMENTS = 50

export const SUBSCRIBED_PULL_REQUESTS_QUERY = `query SubscribedPullRequests($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequest {
      id
      headRefOid
      baseRefOid
      mergeable
      latestOpinionatedReviews(first: 100) { nodes { id state authorAssociation author { __typename login } } }
      reviewThreads(first: 100) { nodes {
        id isResolved path line
        comments(last: ${MAX_THREAD_COMMENTS}) { nodes { id body state postedAt: publishedAt authorAssociation viewerDidAuthor author { __typename login } } }
      } }
      comments(last: ${MAX_COMMENTS}) { nodes { id body postedAt: createdAt viewerDidAuthor } }
      reviews(last: ${MAX_COMMENTS}, states: [APPROVED, CHANGES_REQUESTED, COMMENTED]) { nodes { id body postedAt: submittedAt viewerDidAuthor } }
      ${CHECK_CONTEXTS_FIELDS}
    }
  }
}`

const GitHubReviewer = Schema.NullOr(
  Schema.Struct({ __typename: Schema.String, login: Schema.String }),
)

const gitHubAuthorFields = {
  author: GitHubReviewer,
  authorAssociation: Schema.String,
}

const writtenFields = {
  id: Schema.String,
  body: Schema.String,
  postedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  viewerDidAuthor: Schema.Boolean,
}

export const SubscribedPullRequestsData = Schema.Struct({
  nodes: Schema.Array(
    Schema.NullOr(
      Schema.Struct({
        id: Schema.String,
        headRefOid: Schema.String,
        baseRefOid: Schema.String,
        mergeable: Mergeable,
        commits: CheckContexts,
        latestOpinionatedReviews: Schema.Struct({
          nodes: Schema.Array(
            Schema.Struct({ id: Schema.String, state: ReviewState, ...gitHubAuthorFields }),
          ),
        }),
        reviewThreads: Schema.Struct({
          nodes: Schema.Array(
            Schema.Struct({
              id: Schema.String,
              isResolved: Schema.Boolean,
              path: Schema.String,
              line: Schema.NullOr(Schema.Int),
              comments: Schema.Struct({
                nodes: Schema.Array(
                  Schema.Struct({
                    ...writtenFields,
                    state: Schema.Literals(["PENDING", "SUBMITTED"]),
                    ...gitHubAuthorFields,
                  }),
                ),
              }),
            }),
          ),
        }),
        comments: Schema.Struct({ nodes: Schema.Array(Schema.Struct(writtenFields)) }),
        reviews: Schema.Struct({ nodes: Schema.Array(Schema.Struct(writtenFields)) }),
      }),
    ),
  ),
})

const ViewerComment = Schema.Struct(Struct.omit(UserCommentEvent.fields, ["_tag", "pullRequest"]))

type ViewerComment = typeof ViewerComment.Type

export const SubscribedDetails = Schema.Struct({
  head: Schema.String,
  base: Schema.String,
  mergeConflict: Schema.NullOr(Schema.Boolean),
  failingChecks: Schema.Array(Check).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  waitingReviewThreads: Schema.Array(WaitingReviewThread).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  changeRequests: Schema.Array(
    Schema.Struct({ reviewId: Schema.String, author: Schema.String }),
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  viewerComments: Schema.Array(ViewerComment).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
})

export type SubscribedDetails = typeof SubscribedDetails.Type

type SubscribedNode = NonNullable<(typeof SubscribedPullRequestsData.Type)["nodes"][number]>

const reviewEventAssociations = new Set(["OWNER", "MEMBER", "COLLABORATOR"])

const countsForReviewEvents = ({
  author,
  authorAssociation,
}: {
  readonly author: typeof GitHubReviewer.Type
  readonly authorAssociation: string
}) => author?.__typename === "Bot" || reviewEventAssociations.has(authorAssociation)

const waitingReviewThreadsOf = ({ reviewThreads }: SubscribedNode) =>
  reviewThreads.nodes.flatMap(
    ({ id, isResolved, path, line, comments }): ReadonlyArray<WaitingReviewThread> => {
      const heard = comments.nodes.filter(
        (comment) =>
          comment.state === "SUBMITTED" &&
          (comment.viewerDidAuthor || countsForReviewEvents(comment)),
      )

      return isResolved ||
        !Arr.isReadonlyArrayNonEmpty(heard) ||
        Arr.lastNonEmpty(heard).viewerDidAuthor
        ? []
        : [
            {
              id,
              path,
              line,
              comments: Arr.map(heard, (comment) => ({
                id: comment.id,
                author: login(comment.author),
                body: comment.body,
              })),
            },
          ]
    },
  )

const viewerCommentsOf = ({ comments, reviews, reviewThreads }: SubscribedNode) => {
  const written = [
    ...[...comments.nodes, ...reviews.nodes].map((comment) => ({ ...comment, reviewThread: null })),
    ...reviewThreads.nodes.flatMap(({ id, path, line, comments: { nodes } }) =>
      nodes.flatMap(({ state, ...comment }) =>
        state === "SUBMITTED" ? [{ ...comment, reviewThread: { id, path, line } }] : [],
      ),
    ),
  ].flatMap(({ id, body, postedAt, reviewThread, viewerDidAuthor }): ReadonlyArray<ViewerComment> =>
    viewerDidAuthor && postedAt !== null && body.trim() !== ""
      ? [{ id, body, postedAt, reviewThread }]
      : [],
  )

  return Arr.sortWith(written, ({ postedAt }) => postedAt, DateTime.Order)
}

export const toSubscribedDetails = (
  data: typeof SubscribedPullRequestsData.Type,
): ReadonlyMap<string, SubscribedDetails> =>
  new Map(
    data.nodes.flatMap((node) =>
      node === null
        ? []
        : [
            [
              node.id,
              {
                head: node.headRefOid,
                base: node.baseRefOid,
                mergeConflict: mergeConflictOf(node),
                failingChecks: checksOfCommits(node.commits).filter(
                  (check) => check.state === "failed",
                ),
                waitingReviewThreads: waitingReviewThreadsOf(node),
                changeRequests: node.latestOpinionatedReviews.nodes
                  .filter(
                    (review) =>
                      review.state === "CHANGES_REQUESTED" && countsForReviewEvents(review),
                  )
                  .map(({ id, author }) => ({ reviewId: id, author: login(author) })),
                viewerComments: viewerCommentsOf(node),
              },
            ] as const,
          ],
    ),
  )

export const toCandidatesPage = (page: typeof CandidatesConnection.Type): CandidatesPage => ({
  candidates: page.nodes.map((node) => ({
    id: node.id,
    ref: new PullRequestRef({
      owner: node.repository.owner.login,
      repo: node.repository.name,
      number: node.number,
    }),
    url: node.url,
    title: node.title,
    author: login(node.author),
    isDraft: node.isDraft,
    isOpen: node.state === "OPEN",
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    head: node.headRefOid,
    headBranch: node.isCrossRepository ? null : node.headRefName,
    baseBranch: node.baseRefName,
    viewerIsAuthor: node.viewerDidAuthor,
    viewerHasDrafts: (node.pendingReviews.nodes[0]?.comments.totalCount ?? 0) > 0,
    viewerHasSubmittedReview: node.viewerSubmittedReviews.nodes.length > 0,
    reviewRequests: toReviewRequestsPage(node.reviewRequests),
  })),
  nextCursor: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
})
