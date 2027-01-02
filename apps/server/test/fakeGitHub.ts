import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest"
import { validate } from "@octokit/graphql-schema"
import { absurd, Context, Effect, Layer, Schema } from "effect"
import { getOperationAST, parse } from "graphql"
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import { createServer } from "node:http"
import { fromGitHubSide, GitHubDiffSide } from "../src/github/diffSide.ts"
import { lineInPatch } from "../src/github/patchLines.ts"
import {
  type FakeComment,
  type FakeReactionContent,
  type FakeCommit,
  FakePullRequest,
  type FakePullRequestSeed,
  type FakeReviewState,
  type FakeReviewThread,
  VIEWER,
} from "./fakePullRequest.ts"
import {
  author,
  checkContextsNode,
  connectionPage,
  inRepo,
  latestOpinionatedReviews,
  PAGE_SIZE,
  reviewRequestNodes,
} from "./fakeNodes.ts"
import { answerListing, ListingRequest, text } from "./fakePullRequestListing.ts"
import { startFakeGitRemote, type TrafficMeter, trafficMeter } from "./fakeGitRemote.ts"
import { gitBasicAuthorization } from "../src/gitEnv.ts"
import { blobSha, fakeRepositories } from "./fakeRepositories.ts"

interface FakeGraphQLError {
  readonly type: string
  readonly message: string
}

type FakeFailure = number | "disconnect" | "lose-reply"

const PullRequestVariables = Schema.Struct({
  owner: Schema.String,
  name: Schema.String,
  number: Schema.Number,
})

type PullRequestVariables = typeof PullRequestVariables.Type

const FileContentsVariables = Schema.Struct({
  owner: Schema.String,
  name: Schema.String,
  expression: Schema.String,
})

type FileContentsVariables = typeof FileContentsVariables.Type

const AddDraftVariables = Schema.Struct({
  pullRequestId: Schema.String,
  path: Schema.String,
  line: Schema.Int,
  side: GitHubDiffSide,
  body: Schema.String,
})

type AddDraftVariables = typeof AddDraftVariables.Type

const ReviewEvent = Schema.Literals(["COMMENT", "APPROVE", "REQUEST_CHANGES"])

type ReviewEvent = typeof ReviewEvent.Type

const ReviewVariables = { event: ReviewEvent, body: Schema.NullOr(Schema.String) }

const SubmitReviewVariables = Schema.Struct({
  pullRequestReviewId: Schema.String,
  ...ReviewVariables,
})

const AddReviewVariables = Schema.Struct({
  pullRequestId: Schema.String,
  commitOID: Schema.String,
  ...ReviewVariables,
})

const reviewStates = {
  COMMENT: "COMMENTED",
  APPROVE: "APPROVED",
  REQUEST_CHANGES: "CHANGES_REQUESTED",
} as const satisfies Record<ReviewEvent, FakeReviewState>

const ownPullRequestRefusals: Partial<Record<ReviewEvent, string>> = {
  APPROVE: "Can not approve your own pull request",
  REQUEST_CHANGES: "Can not request changes on your own pull request",
}

const unprocessable = (field: string, message: string) => ({
  data: { [field]: null },
  errors: [{ type: "UNPROCESSABLE", path: [field], message }],
})

const prNode = (pr: FakePullRequest) => ({
  id: pr.id,
  repository: {
    owner: { login: pr.owner },
    name: pr.repo,
    viewerPermission: pr.viewerPermission,
    viewerDefaultMergeMethod: pr.mergeMethods[0] ?? "MERGE",
    squashMergeAllowed: pr.mergeMethods.includes("SQUASH"),
    mergeCommitAllowed: pr.mergeMethods.includes("MERGE"),
    rebaseMergeAllowed: pr.mergeMethods.includes("REBASE"),
  },
  number: pr.number,
  url: pr.url,
  title: pr.title,
  author: author(pr.author),
  baseRefName: pr.baseBranch,
  headRefName: pr.headBranch,
  baseRefOid: pr.base.sha,
  headRefOid: pr.head.sha,
  updatedAt: pr.updatedAt,
  state: pr.state,
  isDraft: pr.isDraft,
  bodyHTML: pr.bodyHtml,
  reactionGroups: reactionGroups(pr, pr.id),
  body: pr.body,
  viewerDidAuthor: pr.author === VIEWER.login,
  viewerCanUpdate: pr.viewerCanUpdate,
  reviewDecision: pr.reviewDecision,
  mergeable: pr.mergeable,
  latestOpinionatedReviews: { nodes: latestOpinionatedReviews(pr) },
  reviewRequests: { nodes: reviewRequestNodes(pr) },
  commits: checkContextsNode(pr),
  mergeStateStatus: pr.mergeStateStatus,
  isMergeQueueEnabled: pr.mergeQueue,
  isInMergeQueue: pr.inMergeQueue,
  autoMergeRequest: pr.autoMerge ? { __typename: "AutoMergeRequest" } : null,
  viewerCanEnableAutoMerge: pr.viewerCanEnableAutoMerge,
})

const refuseReview = (field: string, pr: FakePullRequest, event: ReviewEvent) => {
  const refusal = pr.author === VIEWER.login ? ownPullRequestRefusals[event] : undefined

  return refusal === undefined ? undefined : unprocessable(field, refusal)
}

const reviewBodyHtml = (body: string | null) => (body === null ? "" : `<p>${body}</p>`)

const unresolvedNode = (id: string) => ({
  data: null,
  errors: [
    {
      type: "NOT_FOUND",
      path: ["node"],
      message: `Could not resolve to a node with the global id of '${id}'`,
    },
  ],
})

const unresolvedMutationNode = (field: string, id: string) => ({
  data: { [field]: null },
  errors: [
    {
      type: "NOT_FOUND",
      path: [field],
      message: `Could not resolve to a node with the global id of '${id}'.`,
    },
  ],
})

const unresolvedRepository = (owner: string, name: string) => ({
  data: { repository: null },
  errors: [
    {
      type: "NOT_FOUND",
      path: ["repository"],
      message: `Could not resolve to a Repository with the name '${owner}/${name}'.`,
    },
  ],
})

const MERGEABLE_NOW = new Set(["CLEAN", "HAS_HOOKS", "UNSTABLE"])

const MergeMethodVariable = Schema.Literals(["SQUASH", "MERGE", "REBASE"])

const MergeVariables = Schema.Struct({
  pullRequestId: Schema.String,
  expectedHeadOid: Schema.String,
})

const GraphQLRequest = Schema.Union([
  Schema.Struct({
    operationName: Schema.Literal("MergePullRequest"),
    variables: Schema.Struct({ ...MergeVariables.fields, mergeMethod: MergeMethodVariable }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("EnablePullRequestAutoMerge"),
    variables: Schema.Struct({
      ...MergeVariables.fields,
      mergeMethod: Schema.NullOr(MergeMethodVariable),
    }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("DisablePullRequestAutoMerge"),
    variables: Schema.Struct({ pullRequestId: Schema.String }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("EnqueuePullRequest"),
    variables: MergeVariables,
  }),
  Schema.Struct({
    operationName: Schema.Literals(["PullRequest", "TourInput"]),
    variables: PullRequestVariables,
  }),
  Schema.Struct({
    operationName: Schema.Literals([
      "PullRequestReviewThreads",
      "PullRequestComments",
      "PullRequestReviews",
      "PullRequestViewedFiles",
      "PullRequestReviewRequests",
    ] satisfies ReadonlyArray<keyof typeof connections>),
    variables: Schema.Struct({ id: Schema.String, after: Schema.NullOr(Schema.String) }),
  }),
  ListingRequest,
  Schema.Struct({
    operationName: Schema.Literal("PullRequestRevision"),
    variables: Schema.Struct({ id: Schema.String }),
  }),
  Schema.Struct({
    operationName: Schema.Literals([
      "PullRequestStatus",
      "PullRequestDescription",
      "PullRequestAutoMerge",
    ]),
    variables: Schema.Struct({ id: Schema.String }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("UpdatePullRequest"),
    variables: Schema.Struct({ pullRequestId: Schema.String, body: Schema.String }),
  }),
  Schema.Struct({
    operationName: Schema.Literals(["MarkFileAsViewed", "UnmarkFileAsViewed"]),
    variables: Schema.Struct({ pullRequestId: Schema.String, path: Schema.String }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("FileContents"),
    variables: FileContentsVariables,
  }),
  Schema.Struct({
    operationName: Schema.Literal("AddPullRequestReviewThread"),
    variables: AddDraftVariables,
  }),
  Schema.Struct({
    operationName: Schema.Literal("DraftState"),
    variables: Schema.Struct({ id: Schema.String }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("UpdatePullRequestReviewComment"),
    variables: Schema.Struct({ id: Schema.String, body: Schema.String }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("DeletePullRequestReviewComment"),
    variables: Schema.Struct({ id: Schema.String }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("SubmitPullRequestReview"),
    variables: SubmitReviewVariables,
  }),
  Schema.Struct({
    operationName: Schema.Literal("AddPullRequestReview"),
    variables: AddReviewVariables,
  }),
  Schema.Struct({
    operationName: Schema.Literal("AddPullRequestReviewThreadReply"),
    variables: Schema.Struct({ pullRequestReviewThreadId: Schema.String, body: Schema.String }),
  }),
  Schema.Struct({
    operationName: Schema.Literals(["ResolveReviewThread", "UnresolveReviewThread"]),
    variables: Schema.Struct({ reviewThreadId: Schema.String }),
  }),
  Schema.Struct({
    operationName: Schema.Literals(["AddReaction", "RemoveReaction"]),
    variables: Schema.Struct({
      subjectId: Schema.String,
      content: Schema.Literals([
        "THUMBS_UP",
        "THUMBS_DOWN",
        "LAUGH",
        "HOORAY",
        "CONFUSED",
        "HEART",
        "ROCKET",
        "EYES",
      ]),
    }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("RepositoryDefaultBranch"),
    variables: Schema.Struct({ owner: Schema.String, name: Schema.String }),
  }),
  Schema.Struct({
    operationName: Schema.Literal("RepositoryBranches"),
    variables: Schema.Struct({
      owner: Schema.String,
      name: Schema.String,
      query: Schema.NullOr(Schema.String),
      after: Schema.NullOr(Schema.String),
    }),
  }),
])

const GraphQLDocument = Schema.Struct({ operationName: Schema.String, query: Schema.String })

export type FakeGraphQLRequest = typeof GraphQLRequest.Type

const reactionGroups = (pr: FakePullRequest | undefined, subjectId: string) =>
  [...(pr?.reactions.get(subjectId) ?? [])].map(([content, logins]) => ({
    content,
    reactors: { totalCount: logins.size },
    viewerHasReacted: logins.has(VIEWER.login),
  }))

export const commentUrl = (id: string) => `https://github.com/comments/${id}`

const commentNode = (comment: FakeComment, pr?: FakePullRequest) => ({
  id: comment.id,
  author: author(comment.author),
  body: text(comment.bodyHtml),
  bodyHTML: comment.bodyHtml,
  url: commentUrl(comment.id),
  createdAt: comment.createdAt,
  reactionGroups: reactionGroups(pr, comment.id),
})

const DRAFT_CREATED_AT = "2026-01-01T00:00:00Z"

const reviewThreads = (pr: FakePullRequest) => [
  ...pr.reviewThreads.map((reviewThread) =>
    reviewThreadNode(
      reviewThread,
      reviewThread.comments.map((comment) => ({
        id: comment.id,
        author: author(comment.author),
        body: text(comment.bodyHtml),
        bodyHTML: comment.bodyHtml,
        url: commentUrl(comment.id),
        createdAt: comment.createdAt,
        state: comment.pending ? "PENDING" : "SUBMITTED",
        diffHunk: reviewThread.diffHunk,
        reactionGroups: reactionGroups(pr, comment.id),
      })),
    ),
  ),
  ...(pr.pendingReview?.drafts ?? []).map((draft) =>
    reviewThreadNode({ ...draft, id: `PRRT_${draft.id}`, resolved: false }, [
      {
        id: draft.id,
        author: author(VIEWER.login),
        body: draft.body,
        bodyHTML: `<p>${draft.body}</p>`,
        url: commentUrl(draft.id),
        createdAt: DRAFT_CREATED_AT,
        state: "PENDING",
        diffHunk: draft.diffHunk,
        reactionGroups: [],
      },
    ]),
  ),
]

const reviewThreadNode = <Comment>(
  reviewThread: Omit<FakeReviewThread, "comments" | "diffHunk">,
  comments: ReadonlyArray<Comment>,
) => ({
  id: reviewThread.id,
  isResolved: reviewThread.resolved,
  isOutdated: reviewThread.outdated,
  path: reviewThread.path,
  line: reviewThread.outdated ? null : (reviewThread.line ?? 1),
  originalLine: reviewThread.line ?? 1,
  diffSide: reviewThread.side,
  subjectType: reviewThread.line === undefined ? "FILE" : "LINE",
  comments: { nodes: comments },
})

const connections = {
  PullRequestViewedFiles: (pr: FakePullRequest) =>
    pr.changedFiles.map((file) => ({
      path: file.path,
      viewerViewedState: pr.viewedPaths.has(file.path)
        ? "VIEWED"
        : file.viewerViewedState === "DISMISSED"
          ? "DISMISSED"
          : "UNVIEWED",
    })),
  PullRequestReviewRequests: reviewRequestNodes,
  PullRequestReviewThreads: reviewThreads,
  PullRequestComments: (pr: FakePullRequest) =>
    pr.comments.map((comment) => commentNode(comment, pr)),
  PullRequestReviews: (pr: FakePullRequest) => [
    ...pr.reviews.map((review) => ({
      id: review.id,
      author: author(review.author),
      state: review.state,
      body: text(review.bodyHtml),
      bodyHTML: review.bodyHtml,
      url: commentUrl(review.id),
      submittedAt: review.submittedAt,
    })),
    ...(pr.pendingReview === undefined
      ? []
      : [
          {
            id: pr.pendingReview.id,
            author: author(VIEWER.login),
            state: "PENDING",
            body: "",
            bodyHTML: "",
            url: commentUrl(pr.pendingReview.id),
            submittedAt: null,
          },
        ]),
  ],
} satisfies Record<string, (pr: FakePullRequest) => ReadonlyArray<unknown>>

const PullRequestFilesParams = Schema.Struct({
  owner: Schema.String,
  repo: Schema.String,
  number: Schema.NumberFromString,
  per_page: Schema.optional(Schema.NumberFromString),
  page: Schema.optional(Schema.NumberFromString),
})

const TreeParams = Schema.Struct({
  owner: Schema.String,
  repo: Schema.String,
  sha: Schema.String,
  recursive: Schema.Literal("1"),
})

const CompareParams = Schema.Struct({
  owner: Schema.String,
  repo: Schema.String,
  range: Schema.String,
})

const BODY_LIMIT = 65_536

const BLOB_TEXT_LIMIT = 512_000

const blob = (contents: string) => {
  const bytes = Buffer.from(contents)
  const isBinary = contents.includes("\u0000")

  return {
    __typename: "Blob",
    isBinary,
    isTruncated: !isBinary && bytes.length > BLOB_TEXT_LIMIT,
    text: isBinary ? null : bytes.subarray(0, BLOB_TEXT_LIMIT).toString(),
  }
}

const treeEntries = (commit: FakeCommit) => {
  const directories = new Set(
    Object.keys(commit.files).flatMap((path) =>
      path
        .split("/")
        .slice(0, -1)
        .map((_, index, parts) => parts.slice(0, index + 1).join("/")),
    ),
  )

  return [
    ...[...directories].map((path) => ({ path, mode: "040000", type: "tree", sha: path })),
    ...Object.entries(commit.files).map(([path, contents]) => ({
      path,
      mode: "100644",
      type: "blob",
      sha: blobSha(contents),
    })),
  ].toSorted((a, b) => (a.path < b.path ? -1 : 1))
}

export interface FakeGitHub {
  readonly url: string
  readonly gitUrl: string
  seedPullRequest(seed: FakePullRequestSeed): FakePullRequest
  pullRequest(reference: {
    readonly owner: string
    readonly repo: string
    readonly number: number
  }): FakePullRequest
  seedBranches(
    repository: { readonly owner: string; readonly repo: string },
    seed: { readonly defaultBranch: string | null; readonly branches: ReadonlyArray<string> },
  ): void
  failNext(path: string, failure: FakeFailure): void
  failNextGraphQL(error: FakeGraphQLError): void
  beforeNext(path: string, action: () => void): void
  readonly gitTraffic: TrafficMeter
  readonly unavailableRepositories: Set<string>
  readonly timingOutRepositories: Set<string>
  readonly unindexedPullRequests: Set<string>
  readonly graphQLRequests: ReadonlyArray<FakeGraphQLRequest>
}

export interface FakeGitHubRequest {
  readonly method: string
  readonly path: string
  readonly graphql: FakeGraphQLRequest | undefined
}

export interface FakeGitHubOptions {
  readonly git?: boolean
  readonly beforeRequest?:
    | ((
        request: FakeGitHubRequest,
        github: FakeGitHub,
      ) => FakeFailure | undefined | Effect.Effect<FakeFailure | undefined>)
    | undefined
}

export const startFakeGitHub = Effect.fnUntraced(function* (options: FakeGitHubOptions = {}) {
  const failures: Array<{ readonly path: string; readonly failure: FakeFailure }> = []
  const graphQLFailures: Array<FakeGraphQLError> = []
  const gitTraffic = trafficMeter()
  const pullRequests: Array<FakePullRequest> = []
  const unavailableRepositories = new Set<string>()
  const timingOutRepositories = new Set<string>()
  const unindexedPullRequests = new Set<string>()

  const repositories = fakeRepositories()

  const gitRemote = options.git
    ? yield* startFakeGitRemote({
        traffic: gitTraffic,
        unavailableRepositories,
        timingOutRepositories,
      })
    : undefined

  const graphQLRequests: Array<FakeGraphQLRequest> = []
  const beforeActions: Array<{ readonly path: string; readonly action: () => void }> = []
  let lastId = 0
  const nextId = (prefix: string) => `${prefix}_${++lastId}`
  let lastTime = 0
  const now = () => new Date((lastTime = Math.max(Date.now(), lastTime + 1))).toISOString()

  const nextNumber = (owner: string, repo: string) => {
    const taken = pullRequests.flatMap((other) =>
      other.owner === owner && other.repo === repo ? [other.number] : [],
    )

    return Math.max(0, ...taken) + 1
  }

  const pullRequestById = (id: string) => pullRequests.find((candidate) => candidate.id === id)

  const commitIn = (owner: string, repo: string, sha: string) =>
    pullRequests.find((pr) => inRepo(owner, repo)(pr) && pr.commits.has(sha))?.commits.get(sha)

  const validCredentials = new Set([`Bearer ${VIEWER.token}`, gitBasicAuthorization(VIEWER.token)])

  const FailuresAndAuth = HttpRouter.middleware(
    (route) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const pathname = new URL(request.url, "http://fake").pathname
        const before = beforeActions.findIndex(({ path }) => pathname.startsWith(path))

        if (before !== -1) beforeActions.splice(before, 1)[0]?.action()

        const graphql =
          options.beforeRequest !== undefined &&
          request.method === "POST" &&
          pathname === "/graphql"
            ? yield* Effect.orDie(HttpServerRequest.schemaBodyJson(GraphQLRequest))
            : undefined

        const decided = options.beforeRequest?.(
          { method: request.method, path: pathname, graphql },
          fake,
        )

        const failing = failures.findIndex(({ path }) => pathname.startsWith(path))

        const failure =
          (Effect.isEffect(decided) ? yield* decided : decided) ??
          (failing === -1 ? undefined : failures.splice(failing, 1)[0]?.failure)

        if (failure === "lose-reply") yield* route

        if (failure === "disconnect" || failure === "lose-reply") {
          NodeHttpServerRequest.toIncomingMessage(request).socket.destroy()

          return HttpServerResponse.empty()
        }

        if (failure !== undefined) return HttpServerResponse.empty({ status: failure })

        if (!validCredentials.has(request.headers["authorization"] ?? "")) {
          return HttpServerResponse.jsonUnsafe({ message: "Bad credentials" }, { status: 401 })
        }

        return yield* route
      }),
    { global: true },
  )

  const pullRequestQuery = (variables: PullRequestVariables) => {
    const answer = pullRequestAnswer(variables)

    return { ...answer, data: { viewer: author(VIEWER.login), ...answer.data } }
  }

  const pullRequestAnswer = ({ owner, name, number }: PullRequestVariables) => {
    const matches = inRepo(owner, name)

    if (!pullRequests.some(matches)) {
      return unresolvedRepository(owner, name)
    }

    const pr = pullRequests.find((candidate) => matches(candidate) && candidate.number === number)

    if (pr === undefined) {
      return {
        data: { repository: { pullRequest: null } },
        errors: [
          {
            type: "NOT_FOUND",
            path: ["repository", "pullRequest"],
            message: `Could not resolve to a PullRequest with the number of ${number}.`,
          },
        ],
      }
    }

    return { data: { repository: { pullRequest: prNode(pr) } } }
  }

  const fileContentsQuery = ({ owner, name, expression }: FileContentsVariables) => {
    if (!pullRequests.some(inRepo(owner, name))) {
      return unresolvedRepository(owner, name)
    }

    const [sha = "", path = ""] = expression.split(/:(.*)/s)
    const contents = commitIn(owner, name, sha)?.files[path]

    return { data: { repository: { object: contents === undefined ? null : blob(contents) } } }
  }

  const draftById = (id: string) => {
    for (const pr of pullRequests) {
      const index = pr.pendingReview?.drafts.findIndex((draft) => draft.id === id) ?? -1

      if (index !== -1) return { pr, index }
    }

    return undefined
  }

  const publishedCommentById = (id: string) => {
    for (const pr of pullRequests) {
      for (const [reviewThreadIndex, reviewThread] of pr.reviewThreads.entries()) {
        const index = reviewThread.comments.findIndex((comment) => comment.id === id)

        if (index !== -1) return { pr, reviewThreadIndex, reviewThread, index }
      }
    }

    return undefined
  }

  const draftState = ({ id }: { readonly id: string }) => {
    if (draftById(id) !== undefined) return { data: { node: { state: "PENDING" } } }

    if (publishedCommentById(id) !== undefined) return { data: { node: { state: "SUBMITTED" } } }

    return unresolvedNode(id)
  }

  const editPublished = (
    id: string,
    edit: (comments: Array<FakeComment>, index: number) => void,
  ) => {
    const found = publishedCommentById(id)

    if (found === undefined) return false

    const comments = [...found.reviewThread.comments]
    edit(comments, found.index)
    found.pr.reviewThreads[found.reviewThreadIndex] = { ...found.reviewThread, comments }

    return true
  }

  const addDraft = ({ pullRequestId, ...draft }: AddDraftVariables) => {
    const pr = pullRequestById(pullRequestId)

    if (pr === undefined) return unresolvedMutationNode("addPullRequestReviewThread", pullRequestId)

    const patch = pr.changedFiles.find((file) => file.path === draft.path)?.patch

    if (
      patch === undefined ||
      lineInPatch(patch, fromGitHubSide(draft.side), draft.line) === null
    ) {
      return { data: { addPullRequestReviewThread: { thread: null } } }
    }

    const added = pr.addDraft({ ...draft, diffHunk: patch })

    return {
      data: {
        addPullRequestReviewThread: {
          thread: {
            path: added.path,
            line: added.line,
            diffSide: added.side,
            comments: { nodes: [{ id: added.id, body: added.body }] },
          },
        },
      },
    }
  }

  const updateDraft = ({ id, body }: { readonly id: string; readonly body: string }) => {
    const field = "updatePullRequestReviewComment"

    if (body.trim() === "") return unprocessable(field, "Body can't be blank")

    const edited = editPublished(id, (comments, index) => {
      comments[index] = { ...comments[index]!, bodyHtml: `<p>${body}</p>` }
    })

    if (edited) return { data: { [field]: { clientMutationId: null } } }

    const found = draftById(id)

    if (found === undefined) return unresolvedMutationNode(field, id)

    const drafts = found.pr.pendingReview!.drafts
    drafts[found.index] = { ...drafts[found.index]!, body }

    return { data: { [field]: { clientMutationId: null } } }
  }

  const deleteDraft = ({ id }: { readonly id: string }) => {
    const field = "deletePullRequestReviewComment"

    if (editPublished(id, (comments, index) => comments.splice(index, 1))) {
      return { data: { [field]: { clientMutationId: null } } }
    }

    const found = draftById(id)

    if (found === undefined) return unresolvedMutationNode(field, id)

    const { pr, index } = found
    pr.pendingReview!.drafts.splice(index, 1)

    if (pr.pendingReview!.drafts.length === 0) pr.pendingReview = undefined

    return { data: { [field]: { clientMutationId: null } } }
  }

  const submitReview = ({
    pullRequestReviewId,
    event,
    body,
  }: typeof SubmitReviewVariables.Type) => {
    const field = "submitPullRequestReview"
    const pr = pullRequests.find((candidate) => candidate.pendingReview?.id === pullRequestReviewId)

    if (pr === undefined) return unresolvedMutationNode(field, pullRequestReviewId)

    const refused = refuseReview(field, pr, event)

    if (refused !== undefined) return refused

    pr.submitPendingReview(reviewStates[event], reviewBodyHtml(body))

    return { data: { [field]: { clientMutationId: null } } }
  }

  const addReview = ({ pullRequestId, commitOID, event, body }: typeof AddReviewVariables.Type) => {
    const field = "addPullRequestReview"
    const pr = pullRequestById(pullRequestId)

    if (pr === undefined) return unresolvedMutationNode(field, pullRequestId)

    if (pr.pendingReview !== undefined) {
      return unprocessable(field, "User can only have one pending review per pull request")
    }

    const refused = refuseReview(field, pr, event)

    if (refused !== undefined) return refused

    if (event === "COMMENT" && body === null) return unprocessable(field, "")

    pr.addReview({
      author: VIEWER.login,
      state: reviewStates[event],
      commit: commitOID,
      bodyHtml: reviewBodyHtml(body),
    })

    return { data: { [field]: { clientMutationId: null } } }
  }

  const reply = ({
    pullRequestReviewThreadId,
    body,
  }: {
    readonly pullRequestReviewThreadId: string
    readonly body: string
  }) => {
    const field = "addPullRequestReviewThreadReply"

    if (body.trim() === "") return { data: { [field]: { comment: null } } }

    for (const pr of pullRequests) {
      const added = pr.reply(pullRequestReviewThreadId, body)

      if (added === undefined) continue

      const { comment, pending } = added

      return {
        data: {
          [field]: {
            comment: { ...commentNode(comment), state: pending ? "PENDING" : "SUBMITTED" },
          },
        },
      }
    }

    return unresolvedMutationNode(field, pullRequestReviewThreadId)
  }

  const setReviewThreadResolved = (
    operationName: "ResolveReviewThread" | "UnresolveReviewThread",
    reviewThreadId: string,
  ) => {
    const resolved = operationName === "ResolveReviewThread"
    const field = resolved ? "resolveReviewThread" : "unresolveReviewThread"

    for (const pr of pullRequests) {
      const updated = pr.setResolved(reviewThreadId, resolved)

      if (updated === undefined) continue

      return { data: { [field]: { thread: { isResolved: updated } } } }
    }

    return unresolvedMutationNode(field, reviewThreadId)
  }

  const setReaction = (
    operationName: "AddReaction" | "RemoveReaction",
    { subjectId, content }: { readonly subjectId: string; readonly content: FakeReactionContent },
  ) => {
    const field = operationName === "AddReaction" ? "addReaction" : "removeReaction"

    const pr = pullRequests.find((candidate) =>
      candidate.react(subjectId, content, VIEWER.login, operationName === "AddReaction"),
    )

    if (pr === undefined) return unresolvedMutationNode(field, subjectId)

    return { data: { [field]: { subject: { reactionGroups: reactionGroups(pr, subjectId) } } } }
  }

  const merge = (
    request: Extract<
      FakeGraphQLRequest,
      {
        readonly operationName:
          | "MergePullRequest"
          | "EnablePullRequestAutoMerge"
          | "EnqueuePullRequest"
      }
    >,
  ) => {
    const field = {
      MergePullRequest: "mergePullRequest",
      EnablePullRequestAutoMerge: "enablePullRequestAutoMerge",
      EnqueuePullRequest: "enqueuePullRequest",
    }[request.operationName]

    const { pullRequestId, expectedHeadOid } = request.variables
    const pr = pullRequestById(pullRequestId)

    if (pr === undefined) return unresolvedMutationNode(field, pullRequestId)

    if (pr.head.sha !== expectedHeadOid) {
      return unprocessable(field, "Head branch was modified. Review and try the merge again.")
    }

    const mergeableNow = MERGEABLE_NOW.has(pr.mergeStateStatus)

    switch (request.operationName) {
      case "MergePullRequest": {
        if (pr.mergeQueue)
          return unprocessable(field, "Changes must be made through the merge queue")

        if (!mergeableNow) return unprocessable(field, "Pull request is not mergeable")

        if (!pr.mergeMethods.includes(request.variables.mergeMethod)) {
          return unprocessable(field, "Merge method is not allowed for this repository")
        }

        pr.mergedWith = request.variables.mergeMethod
        pr.edit({ state: "MERGED" })

        return { data: { [field]: { pullRequest: { ...prNode(pr), mergedAt: pr.mergedAt } } } }
      }

      case "EnablePullRequestAutoMerge":
        if (mergeableNow) return unprocessable(field, "Pull request is in clean status")

        pr.autoMerge = true
        pr.edit({})
        break

      case "EnqueuePullRequest":
        if (!pr.mergeQueue) return unprocessable(field, "Merge queue is not enabled")

        pr.inMergeQueue = true
        pr.edit({})
        break
    }

    return { data: { [field]: { clientMutationId: null } } }
  }

  const disableAutoMerge = (pullRequestId: string) => {
    const field = "disablePullRequestAutoMerge"
    const pr = pullRequestById(pullRequestId)

    if (pr === undefined) return unresolvedMutationNode(field, pullRequestId)

    if (pr.state !== "OPEN" || !pr.autoMerge || pr.viewerPermission === "READ") {
      return unprocessable(field, "Can't disable auto-merge for this pull request")
    }

    pr.autoMerge = false
    pr.edit({})

    return { data: { [field]: { clientMutationId: null } } }
  }

  const answerGraphQL = (request: typeof GraphQLRequest.Type) => {
    switch (request.operationName) {
      case "MergePullRequest":
      case "EnablePullRequestAutoMerge":
      case "EnqueuePullRequest":
        return merge(request)

      case "DisablePullRequestAutoMerge":
        return disableAutoMerge(request.variables.pullRequestId)

      case "PullRequest":
      case "TourInput":
        return pullRequestQuery(request.variables)
      case "PullRequestReviewThreads":
      case "PullRequestComments":
      case "PullRequestReviews":
      case "PullRequestViewedFiles":
      case "PullRequestReviewRequests": {
        const { id, after } = request.variables
        const pr = pullRequestById(id)

        if (pr === undefined) return unresolvedNode(id)

        const page = connectionPage<unknown>(connections[request.operationName](pr), after)

        return { data: { node: { connection: page } } }
      }

      case "RepositoryPullRequests":
      case "SearchPullRequests":
      case "PullRequestObservations":
      case "SubscribedPullRequests":
      case "QueuedPullRequests":
      case "EndedBranchPullRequests":
        return answerListing(request, pullRequests, {
          unavailableRepositories,
          timingOutRepositories,
          unindexedPullRequests,
        })

      case "PullRequestStatus":
      case "PullRequestDescription":
      case "PullRequestAutoMerge": {
        const pr = pullRequestById(request.variables.id)

        if (pr === undefined) return unresolvedNode(request.variables.id)

        return { data: { node: prNode(pr) } }
      }

      case "UpdatePullRequest": {
        const field = "updatePullRequest"
        const { pullRequestId, body } = request.variables
        const pr = pullRequestById(pullRequestId)

        if (pr === undefined) return unresolvedMutationNode(field, pullRequestId)

        if (body.length > BODY_LIMIT) {
          return unprocessable(field, `Body is too long (maximum is ${BODY_LIMIT} characters)`)
        }

        pr.describe(body)

        return { data: { [field]: { pullRequest: prNode(pr) } } }
      }

      case "PullRequestRevision": {
        const pr = pullRequestById(request.variables.id)

        if (pr === undefined) return unresolvedNode(request.variables.id)

        const pending = pr.pendingReview === undefined ? [] : [{ id: pr.pendingReview.id }]

        return {
          data: {
            node: {
              baseRefOid: pr.base.sha,
              headRefOid: pr.head.sha,
              updatedAt: pr.updatedAt,
              reviews: { nodes: pending },
            },
          },
        }
      }

      case "MarkFileAsViewed":
      case "UnmarkFileAsViewed": {
        const { pullRequestId, path } = request.variables
        const pr = pullRequestById(pullRequestId)

        const field =
          request.operationName === "MarkFileAsViewed" ? "markFileAsViewed" : "unmarkFileAsViewed"

        if (pr === undefined) return unresolvedMutationNode(field, pullRequestId)

        if (!pr.changedFiles.some((file) => file.path === path)) {
          return unprocessable(field, "File is not part of the pull request")
        }

        if (request.operationName === "MarkFileAsViewed") pr.viewedPaths.add(path)
        else pr.viewedPaths.delete(path)

        return { data: { [field]: { clientMutationId: null } } }
      }

      case "FileContents":
        return fileContentsQuery(request.variables)

      case "AddPullRequestReviewThread":
        return addDraft(request.variables)

      case "DraftState":
        return draftState(request.variables)

      case "UpdatePullRequestReviewComment":
        return updateDraft(request.variables)

      case "DeletePullRequestReviewComment":
        return deleteDraft(request.variables)

      case "SubmitPullRequestReview":
        return submitReview(request.variables)

      case "AddPullRequestReview":
        return addReview(request.variables)

      case "AddPullRequestReviewThreadReply":
        return reply(request.variables)

      case "ResolveReviewThread":
      case "UnresolveReviewThread":
        return setReviewThreadResolved(request.operationName, request.variables.reviewThreadId)

      case "AddReaction":
      case "RemoveReaction":
        return setReaction(request.operationName, request.variables)

      case "RepositoryDefaultBranch": {
        const { owner, name } = request.variables
        const defaultBranch = repositories.defaultBranch(owner, name)

        if (defaultBranch === undefined) return unresolvedRepository(owner, name)

        return {
          data: {
            repository: {
              defaultBranchRef: defaultBranch === null ? null : { name: defaultBranch },
            },
          },
        }
      }

      case "RepositoryBranches": {
        const { owner, name, query, after } = request.variables
        const seeded = repositories.branches(owner, name)

        if (seeded === undefined) return unresolvedRepository(owner, name)

        return {
          data: {
            repository: {
              refs: connectionPage(
                seeded
                  .filter((branch) => branch.startsWith(query ?? ""))
                  .map((branch) => ({ name: branch })),
                after,
              ),
            },
          },
        }
      }

      default:
        return absurd<never>(request)
    }
  }

  const pullRequestFiles = Effect.gen(function* () {
    const params = yield* Effect.orDie(HttpRouter.schemaParams(PullRequestFilesParams))
    const perPage = Math.min(params.per_page ?? 30, PAGE_SIZE)
    const page = params.page ?? 1

    const pr = pullRequests.find(
      (candidate) =>
        inRepo(params.owner, params.repo)(candidate) && candidate.number === params.number,
    )

    if (pr === undefined) {
      return HttpServerResponse.jsonUnsafe({ message: "Not Found" }, { status: 404 })
    }

    const files = pr.changedFiles.slice((page - 1) * perPage, page * perPage).map((file) => {
      const commit = file.status === "removed" ? pr.base : pr.head
      const contents = commit.files[file.path]

      if (contents === undefined) {
        throw new Error(`Changed file ${file.path} isn't in commit ${commit.sha}`)
      }

      const additions = file.additions ?? 0
      const deletions = file.deletions ?? 0

      return {
        sha: blobSha(contents),
        filename: file.path,
        status: file.status,
        additions,
        deletions,
        patch: file.patch,
        previous_filename: file.previousPath,
      }
    })

    return HttpServerResponse.jsonUnsafe(files)
  })

  const gitTree = Effect.gen(function* () {
    const params = yield* Effect.orDie(HttpRouter.schemaParams(TreeParams))
    const commit = commitIn(params.owner, params.repo, params.sha)

    if (commit === undefined) {
      return HttpServerResponse.jsonUnsafe(
        { message: "Invalid object requested. SHA must identify a commit or a tree." },
        { status: 422 },
      )
    }

    return HttpServerResponse.jsonUnsafe({
      tree: treeEntries(commit),
      truncated: false,
    })
  })

  const compare = Effect.gen(function* () {
    const { owner, repo, range } = yield* Effect.orDie(HttpRouter.schemaParams(CompareParams))

    const sha = pullRequests
      .find((pr) => inRepo(owner, repo)(pr) && pr.mergeBases.has(range))
      ?.mergeBases.get(range)

    return sha === undefined
      ? HttpServerResponse.jsonUnsafe({ message: "Not Found" }, { status: 404 })
      : HttpServerResponse.jsonUnsafe({ merge_base_commit: { sha } })
  })

  const Routes = Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/user/teams",
      HttpServerResponse.jsonUnsafe(
        VIEWER.teams.map((team) => {
          const [owner, slug] = team.split("/")

          return { slug, organization: { login: owner } }
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      "/user",
      HttpServerResponse.jsonUnsafe({ login: VIEWER.login, id: VIEWER.id }),
    ),
    HttpRouter.add(
      "POST",
      "/graphql",
      Effect.gen(function* () {
        const errors = yield* HttpServerRequest.schemaBodyJson(GraphQLDocument).pipe(
          Effect.flatMap(({ operationName, query }) =>
            Effect.try(() =>
              getOperationAST(parse(query), operationName) === null
                ? ["The document has no matching operation"]
                : validate(query).map(({ message }) => message),
            ),
          ),
          Effect.catch(() => Effect.succeed(["Invalid GraphQL document"])),
        )

        if (errors.length > 0)
          return HttpServerResponse.jsonUnsafe(
            { errors: errors.map((message) => ({ message })) },
            { status: 400 },
          )

        const request = yield* Effect.orDie(HttpServerRequest.schemaBodyJson(GraphQLRequest))
        graphQLRequests.push(request)

        const failure = graphQLFailures.shift()

        if (failure !== undefined) {
          return HttpServerResponse.jsonUnsafe({ data: null, errors: [{ ...failure, path: [] }] })
        }

        return HttpServerResponse.jsonUnsafe(answerGraphQL(request))
      }),
    ),
    HttpRouter.add("GET", "/repos/:owner/:repo/pulls/:number/files", pullRequestFiles),
    HttpRouter.add("GET", "/repos/:owner/:repo/git/trees/:sha", gitTree),
    HttpRouter.add("GET", "/repos/:owner/:repo/compare/:range", compare),
    ...(gitRemote === undefined ? [] : [gitRemote.route]),
    FailuresAndAuth,
  )

  const server = createServer()

  const services = yield* Layer.build(
    HttpRouter.serve(Routes, { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layer(() => server, { port: 0, host: "127.0.0.1" })),
    ),
  )

  yield* Effect.addFinalizer(() => Effect.sync(() => server.closeAllConnections()))

  const url = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address)

  const fake: FakeGitHub = {
    url,
    gitUrl: `${url}/git`,
    seedPullRequest: (seed) => {
      const pr = new FakePullRequest(nextId, now, seed, nextNumber, gitRemote?.publish)

      pullRequests.push(pr)

      return pr
    },
    pullRequest: ({ owner, repo, number }) => {
      const found = pullRequests.find((pr) => inRepo(owner, repo)(pr) && pr.number === number)

      if (found === undefined) throw new Error(`No fake PR ${owner}/${repo}#${number}`)

      return found
    },
    seedBranches: repositories.seedBranches,
    failNext: (path, failure) => {
      failures.push({ path, failure })
    },
    failNextGraphQL: (error) => {
      graphQLFailures.push(error)
    },
    beforeNext: (path, action) => {
      beforeActions.push({ path, action })
    },
    gitTraffic,
    unavailableRepositories,
    timingOutRepositories,
    unindexedPullRequests,
    graphQLRequests,
  }

  return fake
})
