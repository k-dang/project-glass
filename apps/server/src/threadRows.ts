import {
  LeadMark,
  repositoryKey,
  Thread,
  type ThreadPlace,
  FollowedRepository,
  SandboxPlace,
  localPlace,
} from "@glass/contracts"
import { Predicate, Schema } from "effect"
import type { ThreadHead } from "./agentHost/protocol"
import type { PlacedThread } from "./Placement"
import { type BranchNaming, BranchNamingJson } from "./threadBranchNaming"

export interface ThreadRow extends PlacedThread {
  readonly branchNaming: BranchNaming
  readonly head: ThreadHead | null
  readonly visited: ReadonlyArray<string>
}

const StoredThread = Schema.Struct({
  id: Thread.fields.id,
  name: Thread.fields.name,
  sandboxProvider: Schema.NullOr(Schema.String),
  owner: Schema.NullOr(FollowedRepository.fields.owner),
  repo: Schema.NullOr(FollowedRepository.fields.repo),
  baseBranch: Schema.NullOr(Schema.String),
  branch: Thread.fields.branch,
  harness: Thread.fields.harness,
  model: Thread.fields.model,
  effort: Thread.fields.effort,
  permissionMode: Thread.fields.permissionMode,
  localSkills: Schema.BooleanFromBit,
  folder: Schema.String,
  createdAt: Thread.fields.createdAt,
  forReview: Schema.BooleanFromBit,
  leadMark: Schema.NullOr(LeadMark),
  startedBy: Schema.NullOr(Schema.String),
  removing: Schema.BooleanFromBit,
  issue: Schema.NullOr(Schema.Int),
  branchNaming: BranchNamingJson,
  head: Schema.NullOr(Schema.String),
  changed: Schema.BooleanFromBit,
  visited: Schema.fromJsonString(Schema.Array(Schema.String)),
})

export const decodeStored = Schema.decodeUnknownEffect(Schema.Array(StoredThread))

export const toRow = ({
  owner,
  repo,
  baseBranch,
  folder,
  sandboxProvider,
  forReview,
  leadMark,
  branchNaming,
  head,
  changed,
  visited,
  ...thread
}: Omit<typeof StoredThread.Type, "removing">): ThreadRow => ({
  thread: new Thread({
    ...thread,
    forReview,
    lead: leadMark === null ? null : { mark: leadMark },
    place:
      sandboxProvider === null ? localPlace : SandboxPlace.make({ providerId: sandboxProvider }),
    checkout:
      owner === null || repo === null || baseBranch === null
        ? null
        : { repository: new FollowedRepository({ owner, repo }), baseBranch },
    sandbox: null,
  }),
  folder,
  forReview,
  branchNaming,
  head: head === null ? null : { commit: head, changed },
  visited,
})

export const branchesHeldBesides = (
  threadId: string,
  repository: FollowedRepository,
  rows: ReadonlyArray<ThreadRow>,
) =>
  rows.flatMap(({ thread: other, branchNaming }) =>
    other.id !== threadId &&
    other.checkout !== null &&
    repositoryKey(other.checkout.repository) === repositoryKey(repository)
      ? [
          ...(other.branch === null ? [] : [other.branch]),
          ...(Predicate.isTagged(branchNaming, "Renaming") ? [branchNaming.branch] : []),
        ]
      : [],
  )

export const threadWith = (thread: Thread, change: Partial<typeof Thread.Type>) =>
  // oxlint-disable-next-line typescript/no-misused-spread -- The fields go straight back into Thread.
  new Thread({ ...thread, ...change })

export const sandboxProviderOf = (place: ThreadPlace) =>
  Predicate.isTagged(place, "sandbox") ? place.providerId : null
