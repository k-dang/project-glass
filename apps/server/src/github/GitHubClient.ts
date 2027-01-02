import {
  AutoMergeNotOn,
  AutoMergeRejected,
  BinaryFile,
  type ChangedFile,
  ReactionSubjectNotFound,
  type ConnectionError,
  DescriptionChanged,
  DescriptionRejected,
  ReviewThreadNotFound,
  Draft,
  DraftNotFound,
  DraftsBlockReply,
  type DraftToFind,
  type FileContents,
  type FollowedRepository,
  FileNotFound,
  FileTooLarge,
  type FoundDraft,
  GitHubConnection,
  GitHubUnavailable,
  LinePlace,
  type NewDraft,
  PullRequest,
  PullRequestAccessDenied,
  PullRequestNotFound,
  PullRequestRef,
  PullRequestStatus,
  type PublishedComment,
  type Reaction,
  type ReactionGroup,
  PullRequestWorkspace,
  RepositoryFiles,
  type ReviewDecision,
  MergeRejected,
  type MergeAction,
  ReviewRejected,
  Revision,
  type RevisionSide,
  SavedDescription,
  StaleRevision,
  TextFile,
  TokenRejected,
  Viewer,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  Data,
  DateTime,
  Effect,
  Equal,
  flow,
  Layer,
  Option,
  Predicate,
  Redacted,
  Result,
  Schema,
} from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http"
import { createHash } from "node:crypto"
import { ServerConfig } from "../ServerConfig"
import { WriteLock } from "../writeLock"
import { GitHubChangedFile, toChangedFile } from "./changedFiles"
import {
  COMMENTS_QUERY,
  GitHubComment,
  GitHubReview,
  GitHubReviewThread,
  RESOLVE_REVIEW_THREAD_MUTATION,
  REVIEW_THREADS_QUERY,
  REVIEWS_QUERY,
  toComment,
  toReviewThreadsAndTimeline,
  UNRESOLVE_REVIEW_THREAD_MUTATION,
} from "./comments"
import { reactionContents, reactionMutation, toReactionGroups } from "./reactions"
import {
  ADD_DRAFT_MUTATION,
  DELETE_COMMENT_MUTATION,
  DRAFT_STATE_QUERY,
  draftsMatching,
  toDrafts,
  UPDATE_DRAFT_MUTATION,
} from "./drafts"
import { fromGitHubSide, toGitHubSide } from "./diffSide"
import { GitHubAuth } from "./GitHubAuth"
import { GitHubErrorResponse, GitHubRequestPolicy } from "./GitHubRequestPolicy"
import {
  type PullRequestObservation,
  type CandidatesPage,
  PULL_REQUEST_OBSERVATIONS_QUERY,
  REPOSITORY_PULL_REQUESTS_QUERY,
  REVIEW_REQUESTS_QUERY,
  type ReviewRequestsPage,
  SEARCH_PULL_REQUESTS_QUERY,
  SUBSCRIBED_PULL_REQUESTS_QUERY,
  type SubscribedDetails,
  updatedSinceSearch,
  toCandidatesPage,
  toObservations,
  toReviewRequestsPage,
  toSubscribedDetails,
} from "./repositoryPullRequests"
import {
  DISABLE_AUTO_MERGE_MUTATION,
  HEAD_MOVED,
  type MergedPullRequest,
  mergedIn,
  mergeOperation,
  mergeProgress,
} from "./merging"
import { toPullRequestStatus } from "./pullRequestStatus"
import { type LookedUpPullRequest, QueuedPullRequests } from "./queuedPullRequests"
import { type Branch, EndedBranchPullRequests, type EndedPullRequest } from "./branchPullRequests"
import {
  type AliasedLookup,
  aliasedAnswers,
  aliasedQuery,
  aliasedVariables,
} from "./aliasedLookups"
import { type GraphQLError, isMissingNode } from "./graphQLErrors"
import { DESCRIPTION_QUERY, UPDATE_DESCRIPTION_MUTATION } from "./description"
import { REPLY_MUTATION } from "./replies"
import { ADD_REVIEW_MUTATION, reviewEvents, SUBMIT_REVIEW_MUTATION } from "./reviews"
import { login } from "./author"
import {
  GitHubViewedFile,
  MARK_FILE_VIEWED_MUTATION,
  UNMARK_FILE_VIEWED_MUTATION,
  VIEWED_FILES_QUERY,
} from "./viewedFiles"

import {
  type GraphQLBody,
  ConnectionPageResponse,
  PULL_REQUEST_QUERY,
  PULL_REQUEST_REVISION_QUERY,
  PULL_REQUEST_STATUS_QUERY,
  TOUR_INPUT_QUERY,
  TourInputResponse,
  FILE_CONTENTS_QUERY,
  PullRequestResponse,
  PullRequestRevisionResponse,
  PullRequestStatusResponse,
  FileContentsResponse,
  RepositoryPullRequestsResponse,
  SearchPullRequestsResponse,
  PullRequestObservationsResponse,
  SubscribedPullRequestsResponse,
  ReviewRequestsResponse,
  AddDraftResponse,
  DraftStateResponse,
  AddReplyResponse,
  DescriptionResponse,
  UpdateDescriptionResponse,
  MergeResponse,
  MutationResponse,
  ReviewThreadResolutionResponse,
  ReactionMutationResponse,
  REPOSITORY_BRANCHES_QUERY,
  REPOSITORY_DEFAULT_BRANCH_QUERY,
  RepositoryBranchesResponse,
  RepositoryDefaultBranchResponse,
} from "./queries"
import { warn } from "../diagnosticLog"

const GitHubUser = Schema.Struct({ login: Schema.String })

const GITHUB_MAX_FILES_PER_PAGE = 100

const GITHUB_MAX_LISTED_FILES = 3000

const MAX_OPEN_ATTEMPTS = 3

export type InputReadError =
  | StaleRevision
  | PullRequestNotFound
  | PullRequestAccessDenied
  | ConnectionError

export interface TourInput {
  readonly title: string
  readonly body: string
  readonly files: ReadonlyArray<ChangedFile>
}

export interface ReviewInput
  extends
    TourInput,
    Pick<PullRequestWorkspace, "lineReviewThreads" | "outdatedReviewThreads" | "timeline"> {
  readonly revision: Revision
}

const GitTree = Schema.Struct({
  tree: Schema.Array(Schema.Struct({ path: Schema.String, type: Schema.String })),
  truncated: Schema.Boolean,
})

const Comparison = Schema.Struct({
  merge_base_commit: Schema.Struct({ sha: Schema.String }),
})

type RepositoryName = Pick<FollowedRepository, "owner" | "repo">

const OBSERVATIONS_BATCH_SIZE = 100

const SUBSCRIBED_BATCH_SIZE = 10

class CommentGone extends Data.TaggedError("CommentGone") {}

const unavailable = (message: string) => (cause: unknown) =>
  warn("GitHub request failed", cause).pipe(
    Effect.andThen(Effect.fail(new GitHubUnavailable({ message }))),
  )

const unreadable = unavailable("GitHub sent a response Glass couldn't read. Try again in a moment.")

const pendingReviewLock = WriteLock.keyed("GitHubClient.pendingReview")

const withPendingReview = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  pendingReviewLock.exclusive("reviews", effect)

const TimeoutAdvice = Context.Reference<string>("@glass/server/TimeoutAdvice", {
  defaultValue: () => "Reload before trying again.",
})

const withDraft = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  withPendingReview(Effect.provideService(effect, TimeoutAdvice, "Try again in a moment."))

const withGitHubDeadline = Effect.timeoutOrElse({
  duration: "30 seconds",
  orElse: () =>
    Effect.flatMap(TimeoutAdvice, (advice) =>
      Effect.fail(
        new GitHubUnavailable({
          message: `GitHub took too long answering. ${advice}`,
        }),
      ),
    ),
})

const revisionOf = (current: { readonly baseRefOid: string; readonly headRefOid: string }) =>
  new Revision({ base: current.baseRefOid, head: current.headRefOid })

const incomplete = (
  why: string,
  message = "GitHub had a problem answering. Try again in a moment.",
) =>
  warn("GitHub returned an incomplete GraphQL response", why).pipe(
    Effect.andThen(Effect.fail(new GitHubUnavailable({ message }))),
  )

const inaccessible =
  (ref: PullRequestRef) =>
  ({ type, message }: GraphQLError) => {
    if (type === "NOT_FOUND") return new PullRequestNotFound({ ref })

    if (type === "FORBIDDEN") return new PullRequestAccessDenied({ ref, message })

    return undefined
  }

const allPages = <A, E>(
  page: (after: string | null) => Effect.Effect<
    {
      readonly nodes: ReadonlyArray<A>
      readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null }
    },
    E
  >,
) => {
  const from = (after: string | null): Effect.Effect<ReadonlyArray<A>, E> =>
    Effect.gen(function* () {
      const { pageInfo, nodes } = yield* page(after)

      if (!pageInfo.hasNextPage || pageInfo.endCursor === null) return nodes

      return [...nodes, ...(yield* from(pageInfo.endCursor))]
    })

  return from(null)
}

const repositoryNotFound = (repository: FollowedRepository) =>
  new GitHubUnavailable({
    message: `GitHub couldn't find ${repository.owner}/${repository.repo}. Check you can open it on GitHub.`,
  })

export class GitHubClient extends Context.Service<
  GitHubClient,
  {
    readonly viewer: Effect.Effect<GitHubConnection, ConnectionError>
    readonly knownViewer: Effect.Effect<GitHubConnection, ConnectionError>
    readonly pullRequest: (
      ref: PullRequestRef,
    ) => Effect.Effect<
      { readonly workspace: PullRequestWorkspace; readonly merged: MergedPullRequest | null },
      PullRequestNotFound | PullRequestAccessDenied | ConnectionError
    >
    readonly tourInput: (
      ref: PullRequestRef,
      revision: Revision,
    ) => Effect.Effect<TourInput, InputReadError>
    readonly reviewInput: (
      ref: PullRequestRef,
      revision: Revision | undefined,
    ) => Effect.Effect<ReviewInput, InputReadError>
    readonly pullRequestStatus: (pullRequestId: string) => Effect.Effect<
      {
        readonly status: PullRequestStatus
        readonly revision: Revision
        readonly updatedAt: DateTime.Utc
        readonly merged: MergedPullRequest | null
      },
      ConnectionError
    >
    readonly repositoryPullRequests: (
      repository: FollowedRepository,
      viewerLogin: string,
      after: string | null,
    ) => Effect.Effect<CandidatesPage, ConnectionError>
    readonly pullRequestsUpdatedSince: (
      repository: FollowedRepository,
      since: DateTime.Utc,
      viewerLogin: string,
      after: string | null,
    ) => Effect.Effect<CandidatesPage, ConnectionError>
    readonly pullRequestObservations: (
      pullRequestIds: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyMap<string, PullRequestObservation>, ConnectionError>
    readonly subscribedPullRequests: (
      pullRequestIds: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyMap<string, SubscribedDetails>, ConnectionError>
    readonly queuedPullRequests: (
      refs: ReadonlyArray<PullRequestRef>,
    ) => Effect.Effect<ReadonlyArray<LookedUpPullRequest | null>, ConnectionError>
    readonly endedBranchPullRequests: (
      branches: ReadonlyArray<Branch>,
    ) => Effect.Effect<ReadonlyArray<ReadonlyArray<EndedPullRequest> | null>, ConnectionError>
    readonly reviewRequests: (
      pullRequestId: string,
      after: string,
    ) => Effect.Effect<ReviewRequestsPage, ConnectionError>
    readonly viewerTeams: Effect.Effect<ReadonlySet<string>, ConnectionError>
    readonly fileContents: (
      ref: PullRequestRef,
      revision: Revision,
      side: RevisionSide,
      path: string,
    ) => Effect.Effect<FileContents, FileNotFound | PullRequestNotFound | ConnectionError>
    readonly repositoryFiles: (
      repository: Pick<FollowedRepository, "owner" | "repo">,
      ref: string,
    ) => Effect.Effect<RepositoryFiles, ConnectionError>
    readonly mergeBase: (
      repository: RepositoryName,
      revision: Revision,
    ) => Effect.Effect<string, ConnectionError>
    readonly repositoryBranches: (
      repository: FollowedRepository,
      startingWith: string,
    ) => Effect.Effect<ReadonlyArray<string>, ConnectionError>
    readonly repositoryDefaultBranch: (
      repository: FollowedRepository,
    ) => Effect.Effect<string | null, ConnectionError>
    readonly setFileViewed: (
      pullRequestId: string,
      revision: Revision,
      path: string,
      viewed: boolean,
    ) => Effect.Effect<void, StaleRevision | ConnectionError>
    readonly createDraft: (draft: NewDraft) => Effect.Effect<Draft, StaleRevision | ConnectionError>
    readonly findDrafts: (
      draft: DraftToFind,
    ) => Effect.Effect<ReadonlyArray<FoundDraft>, ConnectionError>
    readonly updateDraft: (
      id: string,
      body: string,
    ) => Effect.Effect<void, DraftNotFound | ConnectionError>
    readonly deleteDraft: (id: string) => Effect.Effect<void, ConnectionError>
    readonly submitReview: (
      pullRequestId: string,
      revision: Revision,
      decision: ReviewDecision,
      summary: string,
    ) => Effect.Effect<void, StaleRevision | ReviewRejected | ConnectionError>
    readonly mergePullRequest: (
      pullRequestId: string,
      revision: Revision,
      action: MergeAction,
    ) => Effect.Effect<MergedPullRequest | null, StaleRevision | MergeRejected | ConnectionError>
    readonly turnOffAutoMerge: (
      pullRequestId: string,
    ) => Effect.Effect<void, AutoMergeRejected | AutoMergeNotOn | ConnectionError>
    readonly updateDescription: (
      pullRequestId: string,
      previous: string,
      description: string,
    ) => Effect.Effect<SavedDescription, DescriptionChanged | DescriptionRejected | ConnectionError>
    readonly replyToReviewThread: (
      reviewThreadId: string,
      body: string,
    ) => Effect.Effect<PublishedComment, ReviewThreadNotFound | DraftsBlockReply | ConnectionError>
    readonly setReviewThreadResolved: (
      reviewThreadId: string,
      resolved: boolean,
    ) => Effect.Effect<boolean, ReviewThreadNotFound | ConnectionError>
    readonly setReaction: (
      subjectId: string,
      reaction: Reaction,
      reacted: boolean,
    ) => Effect.Effect<ReadonlyArray<ReactionGroup>, ReactionSubjectNotFound | ConnectionError>
  }
>()("@glass/server/github/GitHubClient") {
  static readonly layerNoDeps = Layer.effect(
    GitHubClient,
    Effect.gen(function* () {
      const config = yield* ServerConfig
      const auth = yield* GitHubAuth
      const policy = yield* GitHubRequestPolicy

      const http = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequest(
          flow(
            HttpClientRequest.prependUrl(config.githubApiUrl),
            HttpClientRequest.acceptJson,
            HttpClientRequest.setHeaders({
              "user-agent": "Glass",
              "x-github-api-version": "2022-11-28",
            }),
          ),
        ),
      )

      const send = Effect.fnUntraced(function* <A extends Schema.Top>(
        request: HttpClientRequest.HttpClientRequest,
        schema: A,
        read: (
          response: HttpClientResponse.HttpClientResponse,
        ) => Effect.Effect<unknown, { readonly message: string }> = (response) => response.json,
      ) {
        const { token, source } = yield* auth.resolveToken
        const credential = createHash("sha256").update(Redacted.value(token)).digest("hex")
        const resource = request.url === "/graphql" ? "graphql" : "core"

        const raw = yield* policy
          .run(
            credential,
            resource,
            Effect.gen(function* () {
              const response = yield* http
                .execute(HttpClientRequest.bearerToken(request, token))
                .pipe(Effect.catch(unavailable("Check your internet connection, then try again.")))

              if (response.status === 401) {
                yield* auth.forgetToken

                return yield* new TokenRejected({ tokenSource: source })
              }

              const body =
                response.status === 200
                  ? yield* read(response).pipe(Effect.catch(unreadable))
                  : yield* response.json.pipe(Effect.orElseSucceed(() => null))

              yield* policy.observe(
                credential,
                resource,
                response.status,
                response.headers,
                Option.getOrUndefined(Schema.decodeUnknownOption(GitHubErrorResponse)(body)),
              )

              if (response.status !== 200) {
                return yield* new GitHubUnavailable({
                  message: `GitHub had a problem answering (HTTP ${response.status}). Try again in a moment.`,
                })
              }

              return body
            }),
          )
          .pipe(
            Effect.catchTag("GitHubRequestPaused", ({ retryAt }) =>
              Effect.fail(
                new GitHubUnavailable({
                  message: `GitHub requests are paused until ${new Date(retryAt).toISOString()} to respect its rate limit.`,
                }),
              ),
            ),
          )

        const body = yield* Schema.decodeUnknownEffect(schema)(raw).pipe(Effect.catch(unreadable))

        return { body, source }
      }, withGitHubDeadline)

      const graphql = Effect.fnUntraced(function* <Data, E>(operation: {
        readonly name: string
        readonly query: string
        readonly variables: Record<string, string | number | ReadonlyArray<string> | null>
        readonly response: Schema.Codec<GraphQLBody<Data>, unknown>
        readonly domainError: (error: GraphQLError) => E | undefined
        readonly accepts?: (error: GraphQLError) => boolean
      }) {
        const { body } = yield* send(
          HttpClientRequest.post("/graphql").pipe(
            HttpClientRequest.bodyJsonUnsafe({
              operationName: operation.name,
              query: operation.query,
              variables: operation.variables,
            }),
          ),
          operation.response,
        )

        for (const error of body.errors ?? []) {
          const domainError = operation.domainError(error)

          if (domainError !== undefined) return yield* Effect.fail(domainError)
        }

        const unaccepted = body.errors?.find((error) => operation.accepts?.(error) !== true)

        if (unaccepted !== undefined || body.data == null) {
          return yield* incomplete(unaccepted?.message ?? `${operation.name} answered without data`)
        }

        return body.data
      })

      let lastViewer: GitHubConnection | null = null

      const viewer = send(HttpClientRequest.get("/user"), GitHubUser).pipe(
        Effect.map(
          ({ body, source }) => new GitHubConnection({ login: body.login, tokenSource: source }),
        ),
        Effect.tap((connection) =>
          Effect.sync(() => {
            lastViewer = connection
          }),
        ),
        Effect.withSpan("GitHubClient.viewer"),
      )

      const knownViewer = Effect.suspend(() =>
        lastViewer === null ? viewer : Effect.succeed(lastViewer),
      )

      const pullRequest = Effect.fn("GitHubClient.pullRequest")((ref: PullRequestRef) =>
        readPullRequest(ref).pipe(
          Effect.retry({
            while: Predicate.isTagged("StaleRevision"),
            times: MAX_OPEN_ATTEMPTS - 1,
          }),
          Effect.catchTag("StaleRevision", () =>
            Effect.fail(
              new GitHubUnavailable({
                message:
                  "The pull request kept changing while Glass read it. Try again in a moment.",
              }),
            ),
          ),
        ),
      )

      const readPullRequest = Effect.fnUntraced(function* (ref: PullRequestRef) {
        const details = graphql({
          name: "PullRequest",
          query: PULL_REQUEST_QUERY,
          variables: { owner: ref.owner, name: ref.repo, number: ref.number },
          response: PullRequestResponse,
          domainError: inaccessible(ref),
        })

        const [contents, data] = yield* Effect.all([pullRequestContents(ref), details], {
          concurrency: "unbounded",
        })

        const pr = data.repository?.pullRequest

        if (pr == null) return yield* new PullRequestNotFound({ ref })

        if (!Equal.equals(revisionOf(pr), contents.revision)) return yield* new StaleRevision()

        const workspace = new PullRequestWorkspace({
          viewer: new Viewer(data.viewer),
          pullRequest: new PullRequest({
            id: pr.id,
            ref: new PullRequestRef({
              owner: pr.repository.owner.login,
              repo: pr.repository.name,
              number: pr.number,
            }),
            url: pr.url,
            title: pr.title,
            author: login(pr.author),
            baseBranch: pr.baseRefName,
            headBranch: pr.headRefName,
            description: pr.body,
            descriptionHtml: pr.bodyHTML,
            descriptionReactions: toReactionGroups(pr.reactionGroups ?? []),
            viewerIsAuthor: pr.viewerDidAuthor,
            viewerCanUpdate: pr.viewerCanUpdate,
            ...toPullRequestStatus(pr),
          }),
          ...contents,
        })

        return { workspace, merged: mergedIn({ mergePullRequest: { pullRequest: pr } }) }
      })

      const pullRequestContents = Effect.fnUntraced(function* (ref: PullRequestRef) {
        const before = yield* pullRequestInput(ref, undefined)

        const [gitHubFiles, [reviewThreads, comments, reviews], viewedFiles] = yield* Effect.all(
          [
            changedFiles(ref),
            publishedCommentNodes(before.id),
            allNodes("PullRequestViewedFiles", VIEWED_FILES_QUERY, GitHubViewedFile, before.id),
          ],
          { concurrency: "unbounded" },
        )

        yield* requireRevision(before.id, before.revision)

        const files = gitHubFiles.map(toChangedFile)

        return {
          revision: before.revision,
          updatedAt: before.updatedAt,
          files,
          viewedPaths: viewedFiles.flatMap((file) =>
            file.viewerViewedState === "VIEWED" ? [file.path] : [],
          ),
          ...toReviewThreadsAndTimeline(files, reviewThreads, comments, reviews),
          drafts: toDrafts(files, reviewThreads),
        }
      })

      const pullRequestStatus = Effect.fn("GitHubClient.pullRequestStatus")(function* (
        pullRequestId: string,
      ) {
        const { node } = yield* graphql({
          name: "PullRequestStatus",
          query: PULL_REQUEST_STATUS_QUERY,
          variables: { id: pullRequestId },
          response: PullRequestStatusResponse,
          domainError: () => undefined,
        })

        if (node == null) return yield* incomplete("PullRequestStatus found no PR")

        return {
          status: new PullRequestStatus(toPullRequestStatus(node)),
          revision: revisionOf(node),
          updatedAt: node.updatedAt,
          merged: mergedIn({ mergePullRequest: { pullRequest: node } }),
        }
      })

      const requireRevision = Effect.fnUntraced(function* (
        pullRequestId: string,
        revision: Revision,
      ) {
        const current = yield* currentRevision(pullRequestId)

        if (!Equal.equals(revisionOf(current), revision)) return yield* new StaleRevision()

        return current
      })

      const setFileViewed = Effect.fn("GitHubClient.setFileViewed")(function* (
        pullRequestId: string,
        revision: Revision,
        path: string,
        viewed: boolean,
      ) {
        yield* requireRevision(pullRequestId, revision)

        yield* graphql({
          name: viewed ? "MarkFileAsViewed" : "UnmarkFileAsViewed",
          query: viewed ? MARK_FILE_VIEWED_MUTATION : UNMARK_FILE_VIEWED_MUTATION,
          variables: { pullRequestId, path },
          response: MutationResponse,
          domainError: () => undefined,
        })
      })

      const currentRevision = Effect.fnUntraced(function* (pullRequestId: string) {
        const { node } = yield* graphql({
          name: "PullRequestRevision",
          query: PULL_REQUEST_REVISION_QUERY,
          variables: { id: pullRequestId },
          response: PullRequestRevisionResponse,
          domainError: () => undefined,
        })

        return node ?? (yield* incomplete("PullRequestRevision found no PR"))
      })

      const allNodes = <A>(
        name: string,
        query: string,
        node: Schema.Codec<A, unknown>,
        pullRequestId: string,
      ) => {
        const response = ConnectionPageResponse(node)

        return allPages((after) =>
          Effect.gen(function* () {
            const data = yield* graphql({
              name,
              query,
              variables: { id: pullRequestId, after },
              response,
              domainError: () => undefined,
            })

            if (data.node == null) return yield* incomplete(`${name} found no PR`)

            return data.node.connection
          }),
        )
      }

      const reviewThreadNodes = (pullRequestId: string) =>
        allNodes(
          "PullRequestReviewThreads",
          REVIEW_THREADS_QUERY,
          GitHubReviewThread,
          pullRequestId,
        )

      const publishedCommentNodes = (pullRequestId: string) =>
        Effect.all(
          [
            reviewThreadNodes(pullRequestId),
            allNodes("PullRequestComments", COMMENTS_QUERY, GitHubComment, pullRequestId),
            allNodes("PullRequestReviews", REVIEWS_QUERY, GitHubReview, pullRequestId),
          ],
          { concurrency: "unbounded" },
        )

      const changedFiles = Effect.fnUntraced(function* ({ owner, repo, number }: PullRequestRef) {
        const files: Array<GitHubChangedFile> = []

        for (let page = 1; page <= GITHUB_MAX_LISTED_FILES / GITHUB_MAX_FILES_PER_PAGE; page++) {
          const { body } = yield* send(
            HttpClientRequest.get(`/repos/${owner}/${repo}/pulls/${number}/files`).pipe(
              HttpClientRequest.setUrlParams({ per_page: GITHUB_MAX_FILES_PER_PAGE, page }),
            ),
            Schema.Array(GitHubChangedFile),
          )

          files.push(...body)

          if (body.length < GITHUB_MAX_FILES_PER_PAGE) break
        }

        return files
      })

      const pullRequestInput = Effect.fnUntraced(function* (
        ref: PullRequestRef,
        revision: Revision | undefined,
      ) {
        const data = yield* graphql({
          name: "TourInput",
          query: TOUR_INPUT_QUERY,
          variables: { owner: ref.owner, name: ref.repo, number: ref.number },
          response: TourInputResponse,
          domainError: inaccessible(ref),
        })

        const pr = data.repository?.pullRequest

        if (pr == null) return yield* new PullRequestNotFound({ ref })

        if (revision !== undefined && !Equal.equals(revisionOf(pr), revision)) {
          return yield* new StaleRevision()
        }

        return { ...pr, revision: new Revision({ base: pr.baseRefOid, head: pr.headRefOid }) }
      })

      const alongsideChangedFiles = Effect.fnUntraced(function* <A, E>(
        ref: PullRequestRef,
        metadata: Effect.Effect<A, E>,
      ) {
        const [read, files] = yield* Effect.all([metadata, Effect.exit(changedFiles(ref))], {
          concurrency: "unbounded",
        })

        return [read, (yield* files).map(toChangedFile)] as const
      })

      const tourInput = Effect.fn("GitHubClient.tourInput")(function* (
        ref: PullRequestRef,
        revision: Revision,
      ) {
        const [pr, files] = yield* alongsideChangedFiles(ref, pullRequestInput(ref, revision))

        yield* requireRevision(pr.id, revision)

        return { title: pr.title, body: pr.body, files }
      })

      const reviewInput = Effect.fn("GitHubClient.reviewInput")(function* (
        ref: PullRequestRef,
        revision: Revision | undefined,
      ) {
        const pinned = revision ?? (yield* pullRequestInput(ref, undefined)).revision

        const [
          {
            pr,
            nodes: [reviewThreads, comments, reviews],
          },
          files,
        ] = yield* alongsideChangedFiles(
          ref,
          Effect.gen(function* () {
            const read = yield* pullRequestInput(ref, pinned)

            return { pr: read, nodes: yield* publishedCommentNodes(read.id) }
          }),
        )

        yield* requireRevision(pr.id, pinned)

        return {
          title: pr.title,
          body: pr.body,
          revision: pinned,
          files,
          ...toReviewThreadsAndTimeline(files, reviewThreads, comments, reviews),
        }
      })

      const repositoryPullRequests = Effect.fn("GitHubClient.repositoryPullRequests")(function* (
        ref: FollowedRepository,
        viewerLogin: string,
        after: string | null,
      ) {
        const { repository } = yield* graphql({
          name: "RepositoryPullRequests",
          query: REPOSITORY_PULL_REQUESTS_QUERY,
          variables: { owner: ref.owner, name: ref.repo, viewerLogin, after },
          response: RepositoryPullRequestsResponse,
          domainError: () => undefined,
        })

        if (repository === null)
          return yield* new GitHubUnavailable({
            message: "Couldn't read this repository's pull requests. Try again.",
          })

        return toCandidatesPage(repository.pullRequests)
      })

      const pullRequestsUpdatedSince = Effect.fn("GitHubClient.pullRequestsUpdatedSince")(
        function* (
          repository: FollowedRepository,
          since: DateTime.Utc,
          viewerLogin: string,
          after: string | null,
        ) {
          const { search } = yield* graphql({
            name: "SearchPullRequests",
            query: SEARCH_PULL_REQUESTS_QUERY,
            variables: { query: updatedSinceSearch(repository, since), viewerLogin, after },
            response: SearchPullRequestsResponse,
            domainError: () => undefined,
          })

          return toCandidatesPage(search)
        },
      )

      const nodesById = Effect.fnUntraced(function* <Data, A>(
        operation: {
          readonly name: string
          readonly query: string
          readonly response: Schema.Codec<GraphQLBody<Data>, unknown>
          readonly batchSize: number
          readonly decode: (data: Data) => ReadonlyMap<string, A>
        },
        pullRequestIds: ReadonlyArray<string>,
      ) {
        const batches = yield* Effect.forEach(
          Arr.chunksOf(pullRequestIds, operation.batchSize),
          (ids) =>
            graphql({
              name: operation.name,
              query: operation.query,
              variables: { ids },
              response: operation.response,
              domainError: () => undefined,
              accepts: isMissingNode,
            }).pipe(Effect.map(operation.decode)),
          { concurrency: "unbounded" },
        )

        return new Map(batches.flatMap((batch) => [...batch]))
      })

      const pullRequestObservations = Effect.fn("GitHubClient.pullRequestObservations")(
        (pullRequestIds: ReadonlyArray<string>) =>
          nodesById(
            {
              name: "PullRequestObservations",
              query: PULL_REQUEST_OBSERVATIONS_QUERY,
              response: PullRequestObservationsResponse,
              batchSize: OBSERVATIONS_BATCH_SIZE,
              decode: toObservations,
            },
            pullRequestIds,
          ),
      )

      const subscribedPullRequests = Effect.fn("GitHubClient.subscribedPullRequests")(
        (pullRequestIds: ReadonlyArray<string>) =>
          nodesById(
            {
              name: "SubscribedPullRequests",
              query: SUBSCRIBED_PULL_REQUESTS_QUERY,
              response: SubscribedPullRequestsResponse,
              batchSize: SUBSCRIBED_BATCH_SIZE,
              decode: toSubscribedDetails,
            },
            pullRequestIds,
          ),
      )

      const aliasedBatches = Effect.fnUntraced(function* <I, S extends Schema.Top, A>(
        lookup: AliasedLookup<I, S, A>,
        items: ReadonlyArray<I>,
      ) {
        const batches = yield* Effect.forEach(
          Arr.chunksOf(items, lookup.batchSize),
          (batch) =>
            Effect.gen(function* () {
              const variables = aliasedVariables(lookup, batch)

              const { body } = yield* send(
                HttpClientRequest.post("/graphql").pipe(
                  HttpClientRequest.bodyJsonUnsafe({
                    operationName: lookup.name,
                    query: aliasedQuery(lookup, batch.length),
                    variables,
                  }),
                ),
                lookup.response,
              )

              return yield* Result.match(aliasedAnswers(lookup, batch, body), {
                onSuccess: Effect.succeed,
                onFailure: incomplete,
              })
            }),
          { concurrency: "unbounded" },
        )

        return batches.flat()
      })

      const queuedPullRequests = Effect.fn("GitHubClient.queuedPullRequests")(
        (refs: ReadonlyArray<PullRequestRef>) => aliasedBatches(QueuedPullRequests, refs),
      )

      const endedBranchPullRequests = Effect.fn("GitHubClient.endedBranchPullRequests")(
        (branches: ReadonlyArray<Branch>) => aliasedBatches(EndedBranchPullRequests, branches),
      )

      const reviewRequests = Effect.fn("GitHubClient.reviewRequests")(function* (
        pullRequestId: string,
        after: string,
      ) {
        const { node } = yield* graphql({
          name: "PullRequestReviewRequests",
          query: REVIEW_REQUESTS_QUERY,
          variables: { id: pullRequestId, after },
          response: ReviewRequestsResponse,
          domainError: () => undefined,
        })

        if (node === null) return yield* incomplete("PullRequestReviewRequests found no PR")

        const page = toReviewRequestsPage(node.connection)

        if (page.nextCursor === after)
          return yield* new GitHubUnavailable({
            message: "GitHub couldn't continue the review requests. Try again.",
          })

        return page
      })

      const viewerTeams = Effect.gen(function* () {
        const teams = new Set<string>()

        const schema = Schema.Array(
          Schema.Struct({
            slug: Schema.String,
            organization: Schema.Struct({ login: Schema.String }),
          }),
        )

        for (let page = 1; ; page++) {
          const { body } = yield* send(
            HttpClientRequest.get("/user/teams").pipe(
              HttpClientRequest.setUrlParams({ per_page: 100, page }),
            ),
            schema,
          )

          for (const team of body)
            teams.add(`${team.organization.login}/${team.slug}`.toLowerCase())

          if (body.length < 100) return teams
        }
      })

      const fileContents = Effect.fn("GitHubClient.fileContents")(function* (
        ref: PullRequestRef,
        revision: Revision,
        side: RevisionSide,
        path: string,
      ) {
        const commit = revision[side]

        const { repository } = yield* graphql({
          name: "FileContents",
          query: FILE_CONTENTS_QUERY,
          variables: { owner: ref.owner, name: ref.repo, expression: `${commit}:${path}` },
          response: FileContentsResponse,
          domainError: ({ type }) =>
            type === "NOT_FOUND" ? new PullRequestNotFound({ ref }) : undefined,
        })

        const object = repository?.object

        if (object == null || object.__typename !== "Blob") {
          return yield* new FileNotFound({ path, side })
        }

        if (object.isBinary === true || object.text === null) return BinaryFile.make({})

        if (object.isTruncated) return FileTooLarge.make({})

        return TextFile.make({ text: object.text })
      })

      const repositoryFiles = Effect.fn("GitHubClient.repositoryFiles")(function* (
        { owner, repo }: RepositoryName,
        ref: string,
      ) {
        const { body } = yield* send(
          HttpClientRequest.get(
            `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}`,
          ).pipe(HttpClientRequest.setUrlParams({ recursive: 1 })),
          GitTree,
        )

        return new RepositoryFiles({
          paths: body.tree.flatMap(({ path, type }) => (type === "blob" ? [path] : [])),
          truncated: body.truncated,
        })
      })

      const mergeBase = Effect.fn("GitHubClient.mergeBase")(function* (
        { owner, repo }: RepositoryName,
        { base, head }: Revision,
      ) {
        const { body } = yield* send(
          HttpClientRequest.get(`/repos/${owner}/${repo}/compare/${base}...${head}`).pipe(
            HttpClientRequest.setUrlParams({ per_page: 1, page: 2 }),
          ),
          Comparison,
        )

        return body.merge_base_commit.sha
      })

      const repositoryDefaultBranch = (repository: FollowedRepository) => {
        const notFound = repositoryNotFound(repository)

        return Effect.gen(function* () {
          const data = yield* graphql({
            name: "RepositoryDefaultBranch",
            query: REPOSITORY_DEFAULT_BRANCH_QUERY,
            variables: { owner: repository.owner, name: repository.repo },
            response: RepositoryDefaultBranchResponse,
            domainError: ({ type }) => (type === "NOT_FOUND" ? notFound : undefined),
          })

          if (data.repository === null) return yield* notFound

          return data.repository.defaultBranchRef?.name ?? null
        }).pipe(Effect.withSpan("GitHubClient.repositoryDefaultBranch"))
      }

      const repositoryBranches = (repository: FollowedRepository, startingWith: string) => {
        const notFound = repositoryNotFound(repository)

        return allPages((after) =>
          Effect.gen(function* () {
            const data = yield* graphql({
              name: "RepositoryBranches",
              query: REPOSITORY_BRANCHES_QUERY,
              variables: {
                owner: repository.owner,
                name: repository.repo,
                query: startingWith === "" ? null : startingWith,
                after,
              },
              response: RepositoryBranchesResponse,
              domainError: ({ type }) => (type === "NOT_FOUND" ? notFound : undefined),
            })

            if (data.repository === null) return yield* notFound

            return data.repository.refs
          }),
        ).pipe(
          Effect.map((refs) =>
            refs.map(({ name }) => name).filter((name) => name.startsWith(startingWith)),
          ),
          Effect.withSpan("GitHubClient.repositoryBranches"),
        )
      }

      const createDraft = Effect.fn("GitHubClient.createDraft")(function* (draft: NewDraft) {
        yield* requireRevision(draft.pullRequestId, draft.revision)

        const { addPullRequestReviewThread } = yield* graphql({
          name: "AddPullRequestReviewThread",
          query: ADD_DRAFT_MUTATION,
          variables: {
            pullRequestId: draft.pullRequestId,
            path: draft.path,
            line: draft.line,
            side: toGitHubSide(draft.side),
            body: draft.body,
          },
          response: AddDraftResponse,
          domainError: () => undefined,
        })

        const reviewThread = addPullRequestReviewThread?.thread
        const comment = reviewThread?.comments.nodes[0]

        if (reviewThread == null || reviewThread.line === null || comment === undefined) {
          return yield* incomplete(
            `Placed no review thread on ${draft.path}:${draft.line}`,
            "GitHub didn't accept a Draft on that line. Reload, then try again.",
          )
        }

        return new Draft({
          id: comment.id,
          path: reviewThread.path,
          place: LinePlace.make({
            side: fromGitHubSide(reviewThread.diffSide),
            line: reviewThread.line,
          }),
          body: comment.body,
        })
      }, withDraft)

      const findDrafts = Effect.fn("GitHubClient.findDrafts")(function* (draft: DraftToFind) {
        return draftsMatching(draft, yield* reviewThreadNodes(draft.pullRequestId))
      }, withDraft)

      const draftState = Effect.fnUntraced(function* (id: string) {
        const { node } = yield* graphql({
          name: "DraftState",
          query: DRAFT_STATE_QUERY,
          variables: { id },
          response: DraftStateResponse,
          domainError: ({ type }) => (type === "NOT_FOUND" ? new DraftNotFound({ id }) : undefined),
        })

        return node?.state
      })

      const updateDraft = Effect.fn("GitHubClient.updateDraft")(function* (
        id: string,
        body: string,
      ) {
        if ((yield* draftState(id)) !== "PENDING") return yield* new DraftNotFound({ id })
        yield* graphql({
          name: "UpdatePullRequestReviewComment",
          query: UPDATE_DRAFT_MUTATION,
          variables: { id, body },
          response: MutationResponse,
          domainError: ({ type }) => (type === "NOT_FOUND" ? new DraftNotFound({ id }) : undefined),
        })
      }, withDraft)

      const deleteComment = (id: string) =>
        graphql({
          name: "DeletePullRequestReviewComment",
          query: DELETE_COMMENT_MUTATION,
          variables: { id },
          response: MutationResponse,
          domainError: ({ type }) => (type === "NOT_FOUND" ? new CommentGone() : undefined),
        }).pipe(Effect.catchTag("CommentGone", () => Effect.void))

      const deletePending = Effect.fnUntraced(function* (id: string) {
        const state = yield* draftState(id).pipe(
          Effect.catchTag("DraftNotFound", () => Effect.succeed(undefined)),
        )

        if (state === "PENDING") yield* deleteComment(id)

        return state
      })

      const deleteDraft = Effect.fn("GitHubClient.deleteDraft")(
        deletePending,
        Effect.asVoid,
        withDraft,
      )

      const submitReview = Effect.fn("GitHubClient.submitReview")(function* (
        pullRequestId: string,
        revision: Revision,
        decision: ReviewDecision,
        summary: string,
      ) {
        const current = yield* requireRevision(pullRequestId, revision)

        const pendingReview = current.reviews.nodes[0]
        const event = reviewEvents[decision]
        const body = summary.trim() === "" ? null : summary

        const operation =
          pendingReview === undefined
            ? {
                name: "AddPullRequestReview",
                query: ADD_REVIEW_MUTATION,
                variables: { pullRequestId, commitOID: revision.head, event, body },
              }
            : {
                name: "SubmitPullRequestReview",
                query: SUBMIT_REVIEW_MUTATION,
                variables: { pullRequestReviewId: pendingReview.id, event, body },
              }

        yield* graphql({
          ...operation,
          response: MutationResponse,
          domainError: ({ type, message }) =>
            type === "UNPROCESSABLE" ? new ReviewRejected({ message }) : undefined,
        })
      }, withPendingReview)

      const mergePullRequest = Effect.fn("GitHubClient.mergePullRequest")(function* (
        pullRequestId: string,
        revision: Revision,
        action: MergeAction,
      ) {
        yield* requireRevision(pullRequestId, revision)

        const answer = yield* graphql({
          ...mergeOperation(pullRequestId, revision.head, action),
          response: MergeResponse,
          domainError: ({ message }) =>
            HEAD_MOVED.test(message) ? new StaleRevision() : new MergeRejected({ message }),
        })

        return mergedIn(answer)
      })

      const turnOffAutoMerge = Effect.fn("GitHubClient.turnOffAutoMerge")(function* (
        pullRequestId: string,
      ) {
        yield* graphql({
          name: "DisablePullRequestAutoMerge",
          query: DISABLE_AUTO_MERGE_MUTATION,
          variables: { pullRequestId },
          response: MutationResponse,
          domainError: ({ message }) => new AutoMergeRejected({ message }),
        }).pipe(
          Effect.catchTag("AutoMergeRejected", (rejected) =>
            graphql({
              name: "PullRequestStatus",
              query: PULL_REQUEST_STATUS_QUERY,
              variables: { id: pullRequestId },
              response: PullRequestStatusResponse,
              domainError: () => undefined,
            }).pipe(
              Effect.catch(() => Effect.fail(rejected)),
              Effect.flatMap(({ node }) => {
                const now = node == null ? "auto-merge" : mergeProgress(node)

                return Effect.fail(now === "auto-merge" ? rejected : new AutoMergeNotOn({ now }))
              }),
            ),
          ),
        )
      })

      const updateDescription = Effect.fn("GitHubClient.updateDescription")(function* (
        pullRequestId: string,
        previous: string,
        description: string,
      ) {
        const { node } = yield* graphql({
          name: "PullRequestDescription",
          query: DESCRIPTION_QUERY,
          variables: { id: pullRequestId },
          response: DescriptionResponse,
          domainError: () => undefined,
        })

        if (node === null) return yield* incomplete(`Returned no pull request ${pullRequestId}`)

        if (node.body !== previous && node.body !== description)
          return yield* new DescriptionChanged({ current: node.body })

        const { updatePullRequest } = yield* graphql({
          name: "UpdatePullRequest",
          query: UPDATE_DESCRIPTION_MUTATION,
          variables: { pullRequestId, body: description },
          response: UpdateDescriptionResponse,
          domainError: ({ message }) => new DescriptionRejected({ message }),
        })

        const updated = updatePullRequest?.pullRequest

        if (updated == null)
          return yield* incomplete(`Returned no updated pull request ${pullRequestId}`)

        return new SavedDescription({
          description: updated.body,
          descriptionHtml: updated.bodyHTML,
          updatedAt: updated.updatedAt,
        })
      })

      const replyToReviewThread = Effect.fn("GitHubClient.replyToReviewThread")(
        function* (reviewThreadId: string, body: string) {
          const { addPullRequestReviewThreadReply } = yield* graphql({
            name: "AddPullRequestReviewThreadReply",
            query: REPLY_MUTATION,
            variables: { pullRequestReviewThreadId: reviewThreadId, body },
            response: AddReplyResponse,
            domainError: ({ type }) =>
              type === "NOT_FOUND" ? new ReviewThreadNotFound({ id: reviewThreadId }) : undefined,
          })

          const comment = addPullRequestReviewThreadReply?.comment

          if (comment == null) {
            return yield* incomplete(
              `Added no comment to ${reviewThreadId}`,
              "GitHub didn't accept the Reply. Try again in a moment.",
            )
          }

          if (comment.state === "PENDING" && (yield* deletePending(comment.id)) !== "SUBMITTED") {
            return yield* new DraftsBlockReply()
          }

          return toComment(comment)
        },
        Effect.uninterruptible,
        withPendingReview,
      )

      const setReviewThreadResolved = Effect.fn("GitHubClient.setReviewThreadResolved")(function* (
        reviewThreadId: string,
        resolved: boolean,
      ) {
        const name = resolved ? "ResolveReviewThread" : "UnresolveReviewThread"

        const data = yield* graphql({
          name,
          query: resolved ? RESOLVE_REVIEW_THREAD_MUTATION : UNRESOLVE_REVIEW_THREAD_MUTATION,
          variables: { reviewThreadId },
          response: ReviewThreadResolutionResponse,
          domainError: ({ type }) =>
            type === "NOT_FOUND" ? new ReviewThreadNotFound({ id: reviewThreadId }) : undefined,
        })

        const reviewThread = (resolved ? data.resolveReviewThread : data.unresolveReviewThread)
          ?.thread

        if (reviewThread == null) {
          return yield* incomplete(
            `Returned no review thread for ${reviewThreadId}`,
            "GitHub didn't update the Review thread. Try again in a moment.",
          )
        }

        return reviewThread.isResolved
      })

      const setReaction = Effect.fn("GitHubClient.setReaction")(function* (
        subjectId: string,
        reaction: Reaction,
        reacted: boolean,
      ) {
        const { name, field, query } = reactionMutation(reacted)

        const data = yield* graphql({
          name,
          query,
          variables: { subjectId, content: reactionContents[reaction] },
          response: ReactionMutationResponse,
          domainError: ({ type }) =>
            type === "NOT_FOUND" ? new ReactionSubjectNotFound({ id: subjectId }) : undefined,
        })

        const groups = data[field]?.subject?.reactionGroups

        if (groups == null) {
          return yield* incomplete(
            `Returned no reactions for ${subjectId}`,
            "GitHub didn't update the Reaction. Try again in a moment.",
          )
        }

        return toReactionGroups(groups)
      })

      return GitHubClient.of({
        viewer,
        knownViewer,
        pullRequest,
        tourInput,
        reviewInput,
        pullRequestStatus,
        repositoryPullRequests,
        pullRequestsUpdatedSince,
        pullRequestObservations,
        subscribedPullRequests,
        queuedPullRequests,
        endedBranchPullRequests,
        reviewRequests,
        viewerTeams,
        fileContents,
        repositoryFiles,
        mergeBase,
        repositoryBranches,
        repositoryDefaultBranch,
        setFileViewed,
        createDraft,
        findDrafts,
        updateDraft,
        deleteDraft,
        submitReview,
        mergePullRequest,
        turnOffAutoMerge,
        updateDescription,
        replyToReviewThread,
        setReviewThreadResolved,
        setReaction,
      })
    }),
  )

  static readonly layer = GitHubClient.layerNoDeps.pipe(
    Layer.provide(GitHubRequestPolicy.layer),
    Layer.provide(FetchHttpClient.layer),
  )
}
