import {
  AddToMergeQueue,
  AddToMergeQueueWhenReady,
  Merge,
  type MergeAction,
  MergeMethod,
  type MergeUnderWay,
  MergeWhenReady,
  PullRequestMerged,
  PullRequestRef,
} from "@glass/contracts"
import { Match, Schema } from "effect"
import { GitHubPullRequestState } from "./repositoryPullRequests"

export const MERGING_FIELDS = `mergeStateStatus
      isMergeQueueEnabled
      isInMergeQueue
      autoMergeRequest { __typename }
      viewerCanEnableAutoMerge`

export const MERGING_REPOSITORY_FIELDS = `viewerPermission
        viewerDefaultMergeMethod
        squashMergeAllowed
        mergeCommitAllowed
        rebaseMergeAllowed`

const GitHubMergeMethod = Schema.Literals(["SQUASH", "MERGE", "REBASE"])

export const MergingFields = {
  mergeStateStatus: Schema.Literals([
    "CLEAN",
    "HAS_HOOKS",
    "UNSTABLE",
    "BLOCKED",
    "BEHIND",
    "DIRTY",
    "UNKNOWN",
  ]),
  isMergeQueueEnabled: Schema.Boolean,
  isInMergeQueue: Schema.Boolean,
  autoMergeRequest: Schema.NullOr(Schema.Struct({})),
  viewerCanEnableAutoMerge: Schema.Boolean,
}

export const MergingRepositoryFields = {
  viewerPermission: Schema.NullOr(
    Schema.Literals(["ADMIN", "MAINTAIN", "WRITE", "TRIAGE", "READ"]),
  ),
  viewerDefaultMergeMethod: GitHubMergeMethod,
  squashMergeAllowed: Schema.Boolean,
  mergeCommitAllowed: Schema.Boolean,
  rebaseMergeAllowed: Schema.Boolean,
}

type GitHubMerging = Schema.Struct.Type<typeof MergingFields> & {
  readonly state: typeof GitHubPullRequestState.Type
  readonly isDraft: boolean
  readonly repository: Schema.Struct.Type<typeof MergingRepositoryFields>
}

const methods: Record<typeof GitHubMergeMethod.Type, MergeMethod> = {
  SQUASH: "squash",
  MERGE: "merge",
  REBASE: "rebase",
}

const gitHubMethods: Record<MergeMethod, typeof GitHubMergeMethod.Type> = {
  squash: "SQUASH",
  merge: "MERGE",
  rebase: "REBASE",
}

const defaultMethod = (repository: GitHubMerging["repository"]) => {
  const allowed: Record<MergeMethod, boolean> = {
    squash: repository.squashMergeAllowed,
    merge: repository.mergeCommitAllowed,
    rebase: repository.rebaseMergeAllowed,
  }

  const preferred = methods[repository.viewerDefaultMergeMethod]

  return [preferred, ...MergeMethod.literals].find((method) => allowed[method])
}

const canMerge: Record<NonNullable<GitHubMerging["repository"]["viewerPermission"]>, boolean> = {
  ADMIN: true,
  MAINTAIN: true,
  WRITE: true,
  TRIAGE: false,
  READ: false,
}

const readiness: Record<GitHubMerging["mergeStateStatus"], "now" | "when-ready" | null> = {
  CLEAN: "now",
  HAS_HOOKS: "now",
  UNSTABLE: "now",
  BLOCKED: "when-ready",
  BEHIND: "when-ready",
  DIRTY: null,
  UNKNOWN: null,
}

const actionFor = (pr: GitHubMerging): MergeAction | null => {
  const ready = readiness[pr.mergeStateStatus]

  if (ready === null || (ready === "when-ready" && !pr.viewerCanEnableAutoMerge)) return null

  if (pr.isMergeQueueEnabled) {
    return ready === "now" ? AddToMergeQueue.make({}) : AddToMergeQueueWhenReady.make({})
  }

  const method = defaultMethod(pr.repository)

  if (method === undefined) return null

  return ready === "now" ? Merge.make({ method }) : MergeWhenReady.make({ method })
}

interface Merging {
  readonly mergeAction: MergeAction | null
  readonly mergeUnderWay: MergeUnderWay | null
}

export const toMerging = (pr: GitHubMerging): Merging => {
  const permission = pr.repository.viewerPermission

  if (pr.state !== "OPEN" || pr.isDraft || permission === null || !canMerge[permission]) {
    return { mergeAction: null, mergeUnderWay: null }
  }

  if (pr.isInMergeQueue) return { mergeAction: null, mergeUnderWay: "merge-queue" }

  if (pr.autoMergeRequest !== null) return { mergeAction: null, mergeUnderWay: "auto-merge" }

  return { mergeAction: actionFor(pr), mergeUnderWay: null }
}

const MERGE_MUTATION = `mutation MergePullRequest($pullRequestId: ID!, $expectedHeadOid: GitObjectID!, $mergeMethod: PullRequestMergeMethod!) {
  mergePullRequest(input: { pullRequestId: $pullRequestId, expectedHeadOid: $expectedHeadOid, mergeMethod: $mergeMethod }) {
    pullRequest { number mergedAt headRefOid repository { name owner { login } } }
  }
}`

const AUTO_MERGE_MUTATION = `mutation EnablePullRequestAutoMerge($pullRequestId: ID!, $expectedHeadOid: GitObjectID!, $mergeMethod: PullRequestMergeMethod) {
  enablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId, expectedHeadOid: $expectedHeadOid, mergeMethod: $mergeMethod }) { clientMutationId }
}`

export const DISABLE_AUTO_MERGE_MUTATION = `mutation DisablePullRequestAutoMerge($pullRequestId: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId }) { clientMutationId }
}`

export const AUTO_MERGE_QUERY = `query PullRequestAutoMerge($id: ID!) {
  node(id: $id) {
    ... on PullRequest { state isInMergeQueue autoMergeRequest { __typename } }
  }
}`

export const AutoMergeData = Schema.Struct({
  node: Schema.NullOr(
    Schema.Struct({
      state: GitHubPullRequestState,
      isInMergeQueue: MergingFields.isInMergeQueue,
      autoMergeRequest: MergingFields.autoMergeRequest,
    }),
  ),
})

export const autoMergeNow = (pr: NonNullable<typeof AutoMergeData.Type.node>) => {
  if (pr.state === "MERGED") return "merged"

  if (pr.isInMergeQueue) return "merge-queue"

  return pr.autoMergeRequest === null ? "off" : "on"
}

const ENQUEUE_MUTATION = `mutation EnqueuePullRequest($pullRequestId: ID!, $expectedHeadOid: GitObjectID!) {
  enqueuePullRequest(input: { pullRequestId: $pullRequestId, expectedHeadOid: $expectedHeadOid }) { clientMutationId }
}`

const MergedNode = Schema.Struct({
  number: Schema.Int,
  mergedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  headRefOid: Schema.String,
  repository: Schema.Struct({
    name: Schema.String,
    owner: Schema.Struct({ login: Schema.String }),
  }),
})

export const MergeAnswer = Schema.Struct({
  mergePullRequest: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ pullRequest: Schema.NullOr(MergedNode) })),
  ),
})

export interface MergedPullRequest {
  readonly ref: PullRequestRef
  readonly state: typeof PullRequestMerged.Type
}

export const mergedIn = ({
  mergePullRequest,
}: typeof MergeAnswer.Type): MergedPullRequest | null => {
  const pr = mergePullRequest?.pullRequest

  if (pr == null || pr.mergedAt === null) return null

  return {
    ref: new PullRequestRef({
      owner: pr.repository.owner.login,
      repo: pr.repository.name,
      number: pr.number,
    }),
    state: PullRequestMerged.make({ mergedAt: pr.mergedAt, head: pr.headRefOid }),
  }
}

export const mergeOperation = (pullRequestId: string, head: string, action: MergeAction) => {
  const target = { pullRequestId, expectedHeadOid: head }

  return Match.value(action).pipe(
    Match.tagsExhaustive({
      Merge: ({ method }) => ({
        name: "MergePullRequest",
        query: MERGE_MUTATION,
        variables: { ...target, mergeMethod: gitHubMethods[method] },
      }),
      MergeWhenReady: ({ method }) => ({
        name: "EnablePullRequestAutoMerge",
        query: AUTO_MERGE_MUTATION,
        variables: { ...target, mergeMethod: gitHubMethods[method] },
      }),
      AddToMergeQueue: () => ({
        name: "EnqueuePullRequest",
        query: ENQUEUE_MUTATION,
        variables: target,
      }),
      AddToMergeQueueWhenReady: () => ({
        name: "EnablePullRequestAutoMerge",
        query: AUTO_MERGE_MUTATION,
        variables: { ...target, mergeMethod: null },
      }),
    }),
  )
}

export const HEAD_MOVED = /head branch was modified/i
