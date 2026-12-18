import {
  LeadMark,
  repositoryKey,
  Thread,
  type ThreadPlace,
  type ThreadSkillPack,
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
}

const StoredThread = Schema.Struct({
  id: Thread.fields.id,
  name: Thread.fields.name,
  sandboxProvider: Schema.NullOr(Schema.String),
  owner: FollowedRepository.fields.owner,
  repo: FollowedRepository.fields.repo,
  baseBranch: Thread.fields.baseBranch,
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
  swarmId: Schema.NullOr(Schema.String),
  removing: Schema.BooleanFromBit,
  issue: Schema.NullOr(Schema.Int),
  branchNaming: BranchNamingJson,
  head: Schema.NullOr(Schema.String),
  changed: Schema.BooleanFromBit,
})

export const decodeStored = Schema.decodeUnknownEffect(Schema.Array(StoredThread))

export const toRow = (
  {
    owner,
    repo,
    folder,
    sandboxProvider,
    forReview,
    leadMark,
    branchNaming,
    head,
    changed,
    ...thread
  }: Omit<typeof StoredThread.Type, "removing">,
  skillPacks: ReadonlyArray<ThreadSkillPack>,
): ThreadRow => ({
  thread: new Thread({
    ...thread,
    forReview,
    lead: leadMark === null ? null : { mark: leadMark },
    skillPacks,
    place:
      sandboxProvider === null ? localPlace : SandboxPlace.make({ providerId: sandboxProvider }),
    repository: new FollowedRepository({ owner, repo }),
    sandbox: null,
  }),
  folder,
  forReview,
  branchNaming,
  head: head === null ? null : { commit: head, changed },
})

export const branchesHeldBesides = (thread: Thread, rows: ReadonlyArray<ThreadRow>) =>
  rows.flatMap(({ thread: other, branchNaming }) =>
    other.id !== thread.id && repositoryKey(other.repository) === repositoryKey(thread.repository)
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
