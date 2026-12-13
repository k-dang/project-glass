import {
  BinaryFile,
  type ChangedFile,
  ReactionSubjectNotFound,
  type ConnectionError,
  ReviewThreadNotFound,
  Draft,
  DraftNotFound,
  DraftsBlockReply,
  type FileContents,
  type FollowedRepository,
  FileNotFound,
  FileTooLarge,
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
  StaleRevision,
  TextFile,
  TokenRejected,
  type TokenSource,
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
  toDrafts,
  UPDATE_DRAFT_MUTATION,
} from "./drafts"
import { fromGitHubSide, toGitHubSide } from "./diffSide"
import { GitHubAuth } from "./GitHubAuth"
import {
  BackgroundGitHubRequest,
  GitHubErrorResponse,
  GitHubRequestPolicy,
} from "./GitHubRequestPolicy"
import {
  type Attention,
  type PullRequestObservation,
  type CandidatesPage,
  PULL_REQUEST_ATTENTION_QUERY,
  PULL_REQUEST_OBSERVATIONS_QUERY,
  REPOSITORY_PULL_REQUESTS_QUERY,
  REVIEW_REQUESTS_QUERY,
  type ReviewRequestsPage,
  SEARCH_PULL_REQUESTS_QUERY,
  SUBSCRIBED_PULL_REQUESTS_QUERY,
  type SubscribedPullRequest,
  updatedSinceSearch,
  toAttention,
  toCandidatesPage,
  toObservations,
  toReviewRequestsPage,
  toSubscribedPullRequests,
} from "./repositoryPullRequests"
import { HEAD_MOVED, mergeOperation } from "./merging"
import { toPullRequestStatus } from "./pullRequestStatus"
import { type LookedUpPullRequest, QueuedPullRequests } from "./queuedPullRequests"
import { type Branch, EndedBranchPullRequests, type EndedPullRequest } from "./branchPullRequests"
import {
  type AliasedLookup,
  aliasedAnswers,
  aliasedQuery,
  aliasedVariables,
} from "./aliasedLookups"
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
  type GraphQLError,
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
  PullRequestAttentionResponse,
  PullRequestObservationsResponse,
  SubscribedPullRequestsResponse,
  ReviewRequestsResponse,
  AddDraftResponse,
  DraftStateResponse,
  AddReplyResponse,
  MutationResponse,
  ReviewThreadResolutionResponse,
  ReactionMutationResponse,
  REPOSITORY_BRANCHES_QUERY,
  REPOSITORY_DEFAULT_BRANCH_QUERY,
  RepositoryBranchesResponse,
  RepositoryDefaultBranchResponse,
  COMMIT_AT_REVISION_QUERY,
  CommitAtRevisionResponse,
} from "./queries"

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

type RepositoryName = Pick<FollowedRepository, "owner" | "repo">

export class RepositoryMissing extends Data.TaggedError("RepositoryMissing") {}

const missingRepository = ({ type }: GraphQLError) =>
  type === "NOT_FOUND" || type === "FORBIDDEN" ? new RepositoryMissing() : undefined

const foundRepository = <A>({ repository }: { readonly repository: A | null }) =>
  repository === null ? Effect.fail(new RepositoryMissing()) : Effect.succeed(repository)

const OBSERVATIONS_BATCH_SIZE = 100

const ATTENTION_BATCH_SIZE = 50

const SUBSCRIBED_BATCH_SIZE = 10

class CommentGone extends Data.TaggedError("CommentGone") {}

const unavailable = (message: string) => (cause: { readonly message: string }) =>
  Effect.logWarning("GitHub request failed", cause.message).pipe(
    Effect.andThen(Effect.fail(new GitHubUnavailable({ message }))),
  )

const pendingReviewLock = WriteLock.keyed("GitHubClient.pendingReview")

const readsLock = WriteLock.keyed("GitHubClient.reads")

const withPendingReview = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  pendingReviewLock.exclusive("reviews", effect)

const withReads = <A, E, R>(effect: Effect.Effect<A, E, R>) => readsLock.exclusive("reads", effect)

const withGitHubDeadline = Effect.timeoutOrElse({
  duration: "30 seconds",
  orElse: () =>
    Effect.fail(
      new GitHubUnavailable({
        message: "GitHub took too long answering. Reload before trying again.",
      }),
    ),
})

const revisionOf = (current: { readonly baseRefOid: string; readonly headRefOid: string }) =>
  new Revision({ base: current.baseRefOid, head: current.headRefOid })

const missingPullRequest = (operation: string) =>
  unavailable("GitHub had a problem answering. Try again in a moment.")({
    message: `GraphQL ${operation} couldn't resolve the pull request it just read`,
  })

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
      PullRequestWorkspace,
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
    readonly currentRevision: (pullRequestId: string) => Effect.Effect<Revision, ConnectionError>
    readonly hasChanged: (
      pullRequestId: string,
      revision: Revision,
      updatedAt: DateTime.Utc,
    ) => Effect.Effect<boolean, ConnectionError>
    readonly pullRequestStatus: (
      pullRequestId: string,
    ) => Effect.Effect<PullRequestStatus, ConnectionError>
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
    readonly pullRequestAttention: (
      pullRequestIds: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyMap<string, Attention>, ConnectionError>
    readonly subscribedPullRequests: (
      pullRequestIds: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyMap<string, SubscribedPullRequest>, ConnectionError>
    readonly queuedPullRequests: (
      refs: ReadonlyArray<PullRequestRef>,
    ) => Effect.Effect<ReadonlyArray<LookedUpPullRequest | null>, ConnectionError>
    readonly endedBranchPullRequests: (
      branches: ReadonlyArray<Branch>,
    ) => Effect.Effect<ReadonlyArray<EndedPullRequest | null>, ConnectionError>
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
    readonly repositoryBranches: (
      repository: FollowedRepository,
      startingWith: string,
    ) => Effect.Effect<ReadonlyArray<string>, ConnectionError>
    readonly repositoryDefaultBranch: (
      repository: FollowedRepository,
    ) => Effect.Effect<string | null, ConnectionError>
    readonly commitOf: (
      repository: RepositoryName,
      revision: string | null,
    ) => Effect.Effect<string | null, RepositoryMissing | ConnectionError>
    readonly tarball: (
      repository: RepositoryName,
      commit: string,
    ) => Effect.Effect<Uint8Array, ConnectionError>
    readonly setFileViewed: (
      pullRequestId: string,
      revision: Revision,
      path: string,
      viewed: boolean,
    ) => Effect.Effect<void, StaleRevision | ConnectionError>
    readonly createDraft: (draft: NewDraft) => Effect.Effect<Draft, StaleRevision | ConnectionError>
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
    ) => Effect.Effect<void, StaleRevision | MergeRejected | ConnectionError>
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

      const reads = new Map<
        string,
        Effect.Effect<{ readonly body: unknown; readonly source: TokenSource }, ConnectionError>
      >()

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
        {
          readKey,
          read = (response) => response.json,
        }: {
          readonly readKey?: string | undefined
          readonly read?: (
            response: HttpClientResponse.HttpClientResponse,
          ) => Effect.Effect<unknown, { readonly message: string }>
        } = {},
      ) {
        const { token, source } = yield* auth.resolveToken
        const credential = createHash("sha256").update(Redacted.value(token)).digest("hex")
        const resource = request.url === "/graphql" ? "graphql" : "core"
        const mutation = request.method !== "GET" && readKey === undefined
        const background = yield* BackgroundGitHubRequest

        const key = JSON.stringify([
          credential,
          source,
          background,
          request.url,
          request.urlParams,
          readKey,
        ])

        const perform = policy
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
                  ? yield* read(response).pipe(
                      Effect.catch(
                        unavailable(
                          "GitHub sent a response Glass couldn't read. Try again in a moment.",
                        ),
                      ),
                    )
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

              return { body, source }
            }),
          )
          .pipe(
            withGitHubDeadline,
            Effect.catchTag("GitHubRequestPaused", ({ retryAt }) =>
              Effect.fail(
                new GitHubUnavailable({
                  message: `GitHub requests are paused until ${new Date(retryAt).toISOString()} to respect its rate limit.`,
                }),
              ),
            ),
          )

        const answer = mutation
          ? yield* Effect.sync(() => reads.clear()).pipe(
              Effect.andThen(perform),
              Effect.onExit(() => Effect.sync(() => reads.clear())),
            )
          : yield* Effect.gen(function* () {
              const shared = yield* Effect.gen(function* () {
                const pending = reads.get(key)

                if (pending !== undefined) return pending

                const created = yield* Effect.cached(
                  perform.pipe(
                    Effect.onExit(() =>
                      Effect.sync(() => {
                        if (reads.get(key) === created) reads.delete(key)
                      }),
                    ),
                  ),
                )

                reads.set(key, created)

                return created
              }).pipe(withReads)

              return yield* shared
            })

        const body = yield* Schema.decodeUnknownEffect(schema)(answer.body).pipe(
          Effect.catch(
            unavailable("GitHub sent a response Glass couldn't read. Try again in a moment."),
          ),
        )

        return { body, source: answer.source }
      }, withGitHubDeadline)

      const graphql = Effect.fnUntraced(function* <Data, E>(operation: {
        readonly name: string
        readonly query: string
        readonly variables: Record<string, string | number | ReadonlyArray<string> | null>
        readonly response: Schema.Codec<GraphQLBody<Data>, unknown>
        readonly domainError: (error: GraphQLError) => E | undefined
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
          {
            readKey: /^\s*mutation\b/.test(operation.query)
              ? undefined
              : JSON.stringify([operation.query, operation.variables]),
          },
        )

        for (const error of body.errors ?? []) {
          const domainError = operation.domainError(error)

          if (domainError !== undefined) return yield* Effect.fail(domainError)
        }

        if (body.errors !== undefined || body.data == null) {
          return yield* unavailable("GitHub had a problem answering. Try again in a moment.")({
            message: body.errors?.[0]?.message ?? `GraphQL ${operation.name} answered without data`,
          })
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

      // WARNING: GitHub's REST file list can't be pinned to a base/head pair, so the read retries until the Revision holds.
      const pullRequest = Effect.fn("GitHubClient.pullRequest")(function* (ref: PullRequestRef) {
        for (let attempt = 1; ; attempt++) {
          const workspace = yield* readPullRequest(ref)

          if (yield* isCurrent(workspace.pullRequest.id, workspace.revision)) return workspace

          if (attempt === MAX_OPEN_ATTEMPTS) {
            return yield* new GitHubUnavailable({
              message: "The pull request kept changing while Glass read it. Try again in a moment.",
            })
          }
        }
      })

      const readPullRequest = Effect.fnUntraced(function* (ref: PullRequestRef) {
        const data = yield* graphql({
          name: "PullRequest",
          query: PULL_REQUEST_QUERY,
          variables: { owner: ref.owner, name: ref.repo, number: ref.number },
          response: PullRequestResponse,
          domainError: inaccessible(ref),
        })

        const pr = data.repository?.pullRequest

        if (pr == null) return yield* new PullRequestNotFound({ ref })

        const canonical = new PullRequestRef({
          owner: pr.repository.owner.login,
          repo: pr.repository.name,
          number: pr.number,
        })

        const [gitHubFiles, [reviewThreads, comments, reviews], viewedFiles] = yield* Effect.all(
          [
            changedFiles(canonical),
            publishedCommentNodes(pr.id),
            allNodes("PullRequestViewedFiles", VIEWED_FILES_QUERY, GitHubViewedFile, pr.id),
          ],
          { concurrency: "unbounded" },
        )

        const files = gitHubFiles.map(toChangedFile)

        return new PullRequestWorkspace({
          viewer: new Viewer(data.viewer),
          pullRequest: new PullRequest({
            id: pr.id,
            ref: canonical,
            url: pr.url,
            title: pr.title,
            author: login(pr.author),
            baseBranch: pr.baseRefName,
            headBranch: pr.headRefName,
            descriptionHtml: pr.bodyHTML,
            descriptionReactions: toReactionGroups(pr.reactionGroups ?? []),
            viewerIsAuthor: pr.viewerDidAuthor,
            ...toPullRequestStatus(pr),
          }),
          revision: new Revision({ base: pr.baseRefOid, head: pr.headRefOid }),
          updatedAt: pr.updatedAt,
          files,
          viewedPaths: viewedFiles.flatMap((file) =>
            file.viewerViewedState === "VIEWED" ? [file.path] : [],
          ),
          ...toReviewThreadsAndTimeline(files, reviewThreads, comments, reviews),
          drafts: toDrafts(files, reviewThreads),
        })
      })

      const isCurrent = Effect.fnUntraced(function* (pullRequestId: string, revision: Revision) {
        return Equal.equals(revisionOf(yield* currentRevision(pullRequestId)), revision)
      })

      const hasChanged = Effect.fn("GitHubClient.hasChanged")(function* (
        pullRequestId: string,
        revision: Revision,
        updatedAt: DateTime.Utc,
      ) {
        const current = yield* currentRevision(pullRequestId)

        return (
          !Equal.equals(revisionOf(current), revision) ||
          !DateTime.Equivalence(current.updatedAt, updatedAt)
        )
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

        if (node == null) return yield* missingPullRequest("PullRequestStatus")

        return new PullRequestStatus(toPullRequestStatus(node))
      })

      const setFileViewed = Effect.fn("GitHubClient.setFileViewed")(function* (
        pullRequestId: string,
        revision: Revision,
        path: string,
        viewed: boolean,
      ) {
        if (!(yield* isCurrent(pullRequestId, revision))) yield* new StaleRevision()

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

        return node ?? (yield* missingPullRequest("PullRequestRevision"))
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

            if (data.node == null) return yield* missingPullRequest(name)

            return data.node.connection
          }),
        )
      }

      const publishedCommentNodes = (pullRequestId: string) =>
        Effect.all(
          [
            allNodes(
              "PullRequestReviewThreads",
              REVIEW_THREADS_QUERY,
              GitHubReviewThread,
              pullRequestId,
            ),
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

        if (!(yield* isCurrent(pr.id, revision))) return yield* new StaleRevision()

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

        if (!(yield* isCurrent(pr.id, pinned))) return yield* new StaleRevision()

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

      const pullRequestAttention = Effect.fn("GitHubClient.pullRequestAttention")(
        (pullRequestIds: ReadonlyArray<string>) =>
          nodesById(
            {
              name: "PullRequestAttention",
              query: PULL_REQUEST_ATTENTION_QUERY,
              response: PullRequestAttentionResponse,
              batchSize: ATTENTION_BATCH_SIZE,
              decode: toAttention,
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
              decode: toSubscribedPullRequests,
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
                { readKey: JSON.stringify([lookup.name, variables]) },
              )

              return yield* Result.match(aliasedAnswers(lookup, batch, body), {
                onSuccess: Effect.succeed,
                onFailure: (message) =>
                  unavailable("GitHub had a problem answering. Try again in a moment.")({
                    message,
                  }),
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

        if (node === null) return yield* missingPullRequest("PullRequestReviewRequests")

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

      const commitOf = Effect.fn("GitHubClient.commitOf")(function* (
        { owner, repo }: RepositoryName,
        revision: string | null,
      ) {
        const object = (yield* graphql({
          name: "CommitAtRevision",
          query: COMMIT_AT_REVISION_QUERY,
          variables: { owner, name: repo, revision: revision ?? "HEAD" },
          response: CommitAtRevisionResponse,
          domainError: missingRepository,
        }).pipe(Effect.flatMap(foundRepository))).object

        if (object === null) return null

        if ("oid" in object) return object.oid

        return "target" in object && "oid" in object.target ? object.target.oid : null
      })

      const tarball = Effect.fn("GitHubClient.tarball")(function* (
        { owner, repo }: RepositoryName,
        commit: string,
      ) {
        const { body } = yield* send(
          HttpClientRequest.get(`/repos/${owner}/${repo}/tarball/${commit}`),
          Schema.instanceOf(ArrayBuffer),
          { read: (response) => response.arrayBuffer },
        )

        return new Uint8Array(body)
      })

      // WARNING: GitHub places new Drafts on the current head; this mutation has no commit precondition.
      const createDraft = Effect.fn("GitHubClient.createDraft")(function* (draft: NewDraft) {
        if (!(yield* isCurrent(draft.pullRequestId, draft.revision))) {
          return yield* new StaleRevision()
        }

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
          return yield* unavailable(
            "GitHub didn't accept a Draft on that line. Reload, then try again.",
          )({
            message: `GraphQL AddPullRequestReviewThread placed no review thread on ${draft.path}:${draft.line}`,
          })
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
      }, withPendingReview)

      const requirePending = Effect.fnUntraced(function* (id: string) {
        const { node } = yield* graphql({
          name: "DraftState",
          query: DRAFT_STATE_QUERY,
          variables: { id },
          response: DraftStateResponse,
          domainError: ({ type }) => (type === "NOT_FOUND" ? new DraftNotFound({ id }) : undefined),
        })

        if (node?.state !== "PENDING") yield* new DraftNotFound({ id })
      })

      const updateDraft = Effect.fn("GitHubClient.updateDraft")(function* (
        id: string,
        body: string,
      ) {
        yield* requirePending(id)
        yield* graphql({
          name: "UpdatePullRequestReviewComment",
          query: UPDATE_DRAFT_MUTATION,
          variables: { id, body },
          response: MutationResponse,
          domainError: ({ type }) => (type === "NOT_FOUND" ? new DraftNotFound({ id }) : undefined),
        })
      }, withPendingReview)

      const deleteComment = (id: string) =>
        graphql({
          name: "DeletePullRequestReviewComment",
          query: DELETE_COMMENT_MUTATION,
          variables: { id },
          response: MutationResponse,
          domainError: ({ type }) => (type === "NOT_FOUND" ? new CommentGone() : undefined),
        }).pipe(Effect.catchTag("CommentGone", () => Effect.void))

      const deleteDraft = Effect.fn("GitHubClient.deleteDraft")(
        function* (id: string) {
          yield* requirePending(id)
          yield* deleteComment(id)
        },
        Effect.catchTag("DraftNotFound", () => Effect.void),
        withPendingReview,
      )

      const submitReview = Effect.fn("GitHubClient.submitReview")(function* (
        pullRequestId: string,
        revision: Revision,
        decision: ReviewDecision,
        summary: string,
      ) {
        const current = yield* currentRevision(pullRequestId)

        if (!Equal.equals(revisionOf(current), revision)) yield* new StaleRevision()

        const pendingReview = current.reviews.nodes[0]
        const event = reviewEvents[decision]
        const body = summary.trim() === "" ? null : summary

        const operation =
          pendingReview === undefined
            ? {
                name: "AddPullRequestReview",
                query: ADD_REVIEW_MUTATION,
                variables: { pullRequestId, event, body },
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
        if (!(yield* isCurrent(pullRequestId, revision))) yield* new StaleRevision()

        yield* graphql({
          ...mergeOperation(pullRequestId, revision.head, action),
          response: MutationResponse,
          domainError: ({ message }) =>
            HEAD_MOVED.test(message) ? new StaleRevision() : new MergeRejected({ message }),
        })
      })

      const replyToReviewThread = Effect.fn("GitHubClient.replyToReviewThread")(function* (
        reviewThreadId: string,
        body: string,
      ) {
        const { addPullRequestReviewThreadReply } = yield* Effect.acquireUseRelease(
          graphql({
            name: "AddPullRequestReviewThreadReply",
            query: REPLY_MUTATION,
            variables: { pullRequestReviewThreadId: reviewThreadId, body },
            response: AddReplyResponse,
            domainError: ({ type }) =>
              type === "NOT_FOUND" ? new ReviewThreadNotFound({ id: reviewThreadId }) : undefined,
          }),
          Effect.succeed,
          (result) => {
            const comment = result.addPullRequestReviewThreadReply?.comment

            return comment?.state === "PENDING" ? deleteComment(comment.id) : Effect.void
          },
        )

        const comment = addPullRequestReviewThreadReply?.comment

        if (comment == null) {
          return yield* unavailable("GitHub didn't accept the Reply. Try again in a moment.")({
            message: `GraphQL AddPullRequestReviewThreadReply added no comment to ${reviewThreadId}`,
          })
        }

        if (comment.state === "PENDING") {
          return yield* new DraftsBlockReply()
        }

        return toComment(comment)
      }, withPendingReview)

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
          return yield* unavailable(
            "GitHub didn't update the Review thread. Try again in a moment.",
          )({
            message: `GraphQL ${name} returned no review thread for ${reviewThreadId}`,
          })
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
          return yield* unavailable("GitHub didn't update the Reaction. Try again in a moment.")({
            message: `GraphQL ${name} returned no reactions for ${subjectId}`,
          })
        }

        return toReactionGroups(groups)
      })

      return GitHubClient.of({
        viewer,
        knownViewer,
        pullRequest,
        tourInput,
        reviewInput,
        currentRevision: (pullRequestId) => Effect.map(currentRevision(pullRequestId), revisionOf),
        hasChanged,
        pullRequestStatus,
        repositoryPullRequests,
        pullRequestsUpdatedSince,
        pullRequestObservations,
        pullRequestAttention,
        subscribedPullRequests,
        queuedPullRequests,
        endedBranchPullRequests,
        reviewRequests,
        viewerTeams,
        fileContents,
        repositoryFiles,
        repositoryBranches,
        repositoryDefaultBranch,
        commitOf,
        tarball,
        setFileViewed,
        createDraft,
        updateDraft,
        deleteDraft,
        submitReview,
        mergePullRequest,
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
