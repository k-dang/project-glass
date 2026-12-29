import { absurd, Schema } from "effect"
import {
  author,
  checkContextsNode,
  connectionPage,
  inRepo,
  latestOpinionatedReviews,
  reviewer,
  reviewRequestNodes,
} from "./fakeNodes.ts"
import { type FakePullRequest, VIEWER } from "./fakePullRequest.ts"

export const ListingRequest = Schema.Union([
  Schema.Struct({
    operationName: Schema.Literal("RepositoryPullRequests"),
    variables: Schema.Struct({
      owner: Schema.String,
      name: Schema.String,
      viewerLogin: Schema.String,
      after: Schema.NullOr(Schema.String),
    }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("SearchPullRequests"),
    variables: Schema.Struct({
      query: Schema.String,
      viewerLogin: Schema.String,
      after: Schema.NullOr(Schema.String),
    }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("PullRequestObservations"),
    variables: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("SubscribedPullRequests"),
    variables: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("QueuedPullRequests"),
    variables: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number])),
  }),
  Schema.Struct({
    operationName: Schema.Literals(["OpenBranchPullRequests", "EndedBranchPullRequests"]),
    variables: Schema.Record(Schema.String, Schema.String),
  }),
])

const checksNode = (pr: FakePullRequest) => ({
  nodes: [{ commit: { statusCheckRollup: pr.checks === null ? null : { state: pr.checks } } }],
})

export const text = (html: string) => html.replaceAll(/<[^>]+>/g, "")

const subscribedNode = (pr: FakePullRequest) => ({
  id: pr.id,
  headRefOid: pr.head.sha,
  baseRefOid: pr.base.sha,
  mergeable: pr.mergeable,
  latestOpinionatedReviews: { nodes: latestOpinionatedReviews(pr) },
  commits: checkContextsNode(pr),
  reviewThreads: {
    nodes: [
      ...pr.reviewThreads.map((reviewThread) => ({
        id: reviewThread.id,
        isResolved: reviewThread.resolved,
        path: reviewThread.path,
        line: reviewThread.line ?? null,
        comments: {
          nodes: reviewThread.comments.map((comment) => ({
            id: comment.id,
            body: text(comment.bodyHtml),
            state: comment.pending ? "PENDING" : "SUBMITTED",
            postedAt: comment.pending ? null : comment.createdAt,
            author: reviewer(comment),
            authorAssociation: comment.authorAssociation ?? "NONE",
            viewerDidAuthor: comment.author === VIEWER.login,
          })),
        },
      })),
      ...(pr.pendingReview?.drafts ?? []).map(({ id, path, line, body }) => ({
        id: `PRRT_${id}`,
        isResolved: false,
        path,
        line,
        comments: {
          nodes: [
            {
              id,
              body,
              state: "PENDING",
              postedAt: null,
              author: reviewer({ author: VIEWER.login }),
              authorAssociation: "OWNER",
              viewerDidAuthor: true,
            },
          ],
        },
      })),
    ],
  },
  comments: {
    nodes: pr.comments.map(({ id, bodyHtml, createdAt, author: login }) => ({
      id,
      body: text(bodyHtml),
      postedAt: createdAt,
      viewerDidAuthor: login === VIEWER.login,
    })),
  },
  reviews: {
    nodes: pr.reviews
      .filter(({ state }) => state !== "DISMISSED")
      .map(({ id, bodyHtml, submittedAt, author: login }) => ({
        id,
        body: text(bodyHtml),
        postedAt: submittedAt,
        viewerDidAuthor: login === VIEWER.login,
      })),
  },
})

const candidatesPage = (
  matched: ReadonlyArray<FakePullRequest>,
  viewerLogin: string,
  after: string | null,
) => {
  const page = connectionPage(
    matched.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    after,
  )

  return {
    pageInfo: page.pageInfo,
    nodes: page.nodes.map((pr) => ({
      id: pr.id,
      number: pr.number,
      repository: { owner: { login: pr.owner }, name: pr.repo },
      url: pr.url,
      title: pr.title,
      author: author(pr.author),
      createdAt: pr.createdAt,
      updatedAt: pr.updatedAt,
      headRefOid: pr.head.sha,
      headRefName: pr.headBranch,
      isCrossRepository: pr.isCrossRepository,
      isDraft: pr.isDraft,
      state: pr.state,
      viewerDidAuthor: pr.author === VIEWER.login,
      viewerSubmittedReviews: {
        nodes: pr.reviews
          .filter((review) => review.author?.toLowerCase() === viewerLogin.toLowerCase())
          .slice(0, 1)
          .map((review) => ({ id: review.id })),
      },
      pendingReviews: {
        nodes:
          pr.pendingReview === undefined
            ? []
            : [{ comments: { totalCount: pr.pendingReview.drafts.length } }],
      },
      reviewRequests: connectionPage(reviewRequestNodes(pr), null),
    })),
  }
}

const ignoredSearchTerms = new Set(["is:pr", "sort:updated-desc"])

const searchFilter = (term: string): ((pr: FakePullRequest) => boolean) => {
  const repository = /^repo:([^/]+)\/(.+)$/.exec(term)

  if (repository !== null) return inRepo(repository[1]!, repository[2]!)

  const updated = /^updated:>=(.+)$/.exec(term)

  if (updated !== null) return (pr) => Date.parse(pr.updatedAt) >= Date.parse(updated[1]!)

  if (ignoredSearchTerms.has(term)) return () => true

  throw new Error(`The fake can't search for ${term}`)
}

const repositoryFailure = {
  data: null,
  errors: [{ type: "INTERNAL", path: [], message: "Something went wrong" }],
}

const TIMED_OUT =
  "Something went wrong while executing your query. This may be the result of a timeout."

const queuedNode = (pr: FakePullRequest) => ({
  id: pr.id,
  number: pr.number,
  url: pr.url,
  title: pr.title,
  author: author(pr.author),
  updatedAt: pr.updatedAt,
  isDraft: pr.isDraft,
  state: pr.state,
  baseRefOid: pr.base.sha,
  headRefOid: pr.head.sha,
  mergedAt: pr.mergedAt,
  closedAt: pr.closedAt,
  repository: { owner: { login: pr.owner }, name: pr.repo },
  commits: checksNode(pr),
})

interface QueuedAnswer {
  readonly value: { readonly pullRequest: ReturnType<typeof queuedNode> | null } | null
  readonly error?: {
    readonly type?: string
    readonly path: ReadonlyArray<string>
    readonly message: string
  }
}

const queuedPullRequest = (
  alias: string,
  owner: string,
  name: string,
  number: number,
  pullRequests: ReadonlyArray<FakePullRequest>,
  unavailableRepositories: ReadonlySet<string>,
  timingOutRepositories: ReadonlySet<string>,
): QueuedAnswer => {
  if (timingOutRepositories.has(`${owner}/${name}`)) {
    return {
      value: null,
      error: {
        path: [alias],
        message: TIMED_OUT,
      },
    }
  }

  if (unavailableRepositories.has(`${owner}/${name}`)) {
    return {
      value: null,
      error: {
        type: "FORBIDDEN",
        path: [alias],
        message: "Resource protected by organization SAML enforcement.",
      },
    }
  }

  if (!pullRequests.some(inRepo(owner, name))) {
    return {
      value: null,
      error: {
        type: "NOT_FOUND",
        path: [alias],
        message: `Could not resolve to a Repository with the name '${owner}/${name}'.`,
      },
    }
  }

  const pr = pullRequests.find(
    (candidate) => inRepo(owner, name)(candidate) && candidate.number === number,
  )

  if (pr === undefined) {
    return {
      value: { pullRequest: null },
      error: {
        type: "NOT_FOUND",
        path: [alias, "pullRequest"],
        message: `Could not resolve to a PullRequest with the number of ${number}.`,
      },
    }
  }

  return { value: { pullRequest: queuedNode(pr) } }
}

const queuedPullRequests = (
  variables: Readonly<Record<string, string | number>>,
  pullRequests: ReadonlyArray<FakePullRequest>,
  unavailableRepositories: ReadonlySet<string>,
  timingOutRepositories: ReadonlySet<string>,
) => {
  const answers = Array.from(
    { length: Object.keys(variables).filter((name) => name.startsWith("owner")).length },
    (_, index) =>
      [
        `lookup${index}`,
        queuedPullRequest(
          `lookup${index}`,
          String(variables[`owner${index}`]),
          String(variables[`name${index}`]),
          Number(variables[`number${index}`]),
          pullRequests,
          unavailableRepositories,
          timingOutRepositories,
        ),
      ] as const,
  )

  const data = Object.fromEntries(answers.map(([alias, { value }]) => [alias, value]))
  const errors = answers.flatMap(([, { error }]) => (error === undefined ? [] : [error]))

  return errors.length === 0 ? { data } : { data, errors }
}

const branchPullRequests = (
  wanted: (pr: FakePullRequest) => boolean,
  variables: Readonly<Record<string, string>>,
  pullRequests: ReadonlyArray<FakePullRequest>,
  unavailableRepositories: ReadonlySet<string>,
) => {
  const errors: Array<{ type: string; path: ReadonlyArray<string>; message: string }> = []

  const data = Object.fromEntries(
    Array.from(
      { length: Object.keys(variables).filter((name) => name.startsWith("owner")).length },
      (_, index) => {
        const owner = variables[`owner${index}`]!
        const name = variables[`name${index}`]!
        const branch = variables[`branch${index}`]

        if (unavailableRepositories.has(`${owner}/${name}`)) {
          errors.push({
            type: "FORBIDDEN",
            path: [`lookup${index}`],
            message: "Resource protected by organization SAML enforcement.",
          })

          return [`lookup${index}`, null]
        }

        const nodes = pullRequests
          .filter((pr) => inRepo(owner, name)(pr) && pr.headBranch === branch && wanted(pr))
          .toSorted((a, b) => b.number - a.number)
          .map((pr) => ({
            number: pr.number,
            url: pr.url,
            title: pr.title,
            state: pr.state,
            isCrossRepository: pr.isCrossRepository,
            createdAt: pr.createdAt,
            updatedAt: pr.updatedAt,
            viewerDidAuthor: pr.author === VIEWER.login,
            mergedAt: pr.mergedAt,
            closedAt: pr.closedAt,
            headRefOid: pr.head.sha,
          }))

        return [`lookup${index}`, { pullRequests: { nodes } }]
      },
    ),
  )

  return errors.length === 0 ? { data } : { data, errors }
}

const nodesAnswer = <Node>(
  ids: ReadonlyArray<string>,
  pullRequests: ReadonlyArray<FakePullRequest>,
  { unavailableRepositories, timingOutRepositories }: ListingFaults,
  toNode: (pr: FakePullRequest) => Node,
) => {
  const errors: Array<{ type?: string; path: ReadonlyArray<string | number>; message: string }> = []

  const nodes = ids.map((id, index) => {
    const pr = pullRequests.find((candidate) => candidate.id === id)
    const path = ["nodes", index]

    if (pr === undefined || unavailableRepositories.has(`${pr.owner}/${pr.repo}`)) {
      errors.push({
        type: "NOT_FOUND",
        path,
        message: `Could not resolve to a node with the global id of '${id}'.`,
      })

      return null
    }

    if (timingOutRepositories.has(`${pr.owner}/${pr.repo}`)) {
      errors.push({ path, message: TIMED_OUT })

      return null
    }

    return toNode(pr)
  })

  return errors.length === 0 ? { data: { nodes } } : { data: { nodes }, errors }
}

interface ListingFaults {
  readonly unavailableRepositories: ReadonlySet<string>
  readonly timingOutRepositories: ReadonlySet<string>
  readonly unindexedPullRequests: ReadonlySet<string>
}

export const answerListing = (
  request: typeof ListingRequest.Type,
  pullRequests: ReadonlyArray<FakePullRequest>,
  faults: ListingFaults,
) => {
  const { unavailableRepositories, timingOutRepositories, unindexedPullRequests } = faults

  switch (request.operationName) {
    case "RepositoryPullRequests": {
      const { owner, name, viewerLogin, after } = request.variables

      if (unavailableRepositories.has(`${owner}/${name}`)) return repositoryFailure

      const matched = pullRequests.filter((pr) => inRepo(owner, name)(pr) && pr.state === "OPEN")

      return { data: { repository: { pullRequests: candidatesPage(matched, viewerLogin, after) } } }
    }

    case "SearchPullRequests": {
      const { query, viewerLogin, after } = request.variables
      const repository = /repo:(\S+)/.exec(query)?.[1]

      if (repository !== undefined && unavailableRepositories.has(repository)) {
        return { data: { search: candidatesPage([], viewerLogin, after) } }
      }

      const filters = query.split(" ").map(searchFilter)

      const matched = pullRequests.filter(
        (pr) => !unindexedPullRequests.has(pr.id) && filters.every((matches) => matches(pr)),
      )

      return { data: { search: candidatesPage(matched, viewerLogin, after) } }
    }

    case "PullRequestObservations":
      return nodesAnswer(request.variables.ids, pullRequests, faults, (pr) => ({
        id: pr.id,
        state: pr.state,
        isDraft: pr.isDraft,
        headRefOid: pr.head.sha,
        mergeable: pr.mergeable,
        latestOpinionatedReviews: { nodes: latestOpinionatedReviews(pr) },
        commits: checksNode(pr),
      }))

    case "SubscribedPullRequests":
      return nodesAnswer(request.variables.ids, pullRequests, faults, subscribedNode)

    case "QueuedPullRequests":
      return queuedPullRequests(
        request.variables,
        pullRequests,
        unavailableRepositories,
        timingOutRepositories,
      )

    case "OpenBranchPullRequests":
      return branchPullRequests(
        (pr) => pr.state === "OPEN",
        request.variables,
        pullRequests,
        unavailableRepositories,
      )

    case "EndedBranchPullRequests":
      return branchPullRequests(
        (pr) => pr.state !== "OPEN",
        request.variables,
        pullRequests,
        unavailableRepositories,
      )

    default:
      return absurd<never>(request)
  }
}
