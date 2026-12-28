import {
  LeadMark,
  repositoryKey,
  Thread,
  type ThreadGroup,
  type ThreadPlace,
  FollowedRepository,
  LocalFolder,
  LocalRepository,
  isOnGitHub,
  type ThreadRepository,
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
  repositoryPath: Schema.NullOr(Schema.String),
  usersFolder: Schema.BooleanFromBit,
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
  sideChatOf: Schema.NullOr(Schema.String),
  used: Schema.BooleanFromBit,
  removing: Schema.BooleanFromBit,
  issue: Schema.NullOr(Schema.Int),
  groupId: Schema.NullOr(Schema.String),
  groupName: Schema.NullOr(Schema.String),
  branchNaming: BranchNamingJson,
  head: Schema.NullOr(Schema.String),
  changed: Schema.BooleanFromBit,
  visited: Schema.fromJsonString(Schema.Array(Schema.String)),
})

export const decodeStored = Schema.decodeUnknownEffect(Schema.Array(StoredThread))

const repositoryOf = ({
  owner,
  repo,
  repositoryPath,
}: Pick<typeof StoredThread.Type, "owner" | "repo" | "repositoryPath">) => {
  if (repositoryPath !== null) return new LocalRepository({ path: repositoryPath })

  return owner === null || repo === null ? null : new FollowedRepository({ owner, repo })
}

export const repositoryColumns = (repository: ThreadRepository | null) => {
  const none = { owner: null, repo: null, repository_path: null }

  if (repository === null) return none

  return isOnGitHub(repository)
    ? { ...none, owner: repository.owner, repo: repository.repo }
    : { ...none, repository_path: repository.path }
}

export const groupColumns = (group: ThreadGroup | null) => ({
  group_id: group?.id ?? null,
  group_name: group?.name ?? null,
})

export const toRow = ({
  owner,
  repo,
  repositoryPath,
  usersFolder,
  baseBranch,
  folder,
  sandboxProvider,
  forReview,
  leadMark,
  sideChatOf,
  used,
  groupId,
  groupName,
  branchNaming,
  head,
  changed,
  visited,
  ...thread
}: Omit<typeof StoredThread.Type, "removing">): ThreadRow => {
  const repository = repositoryOf({ owner, repo, repositoryPath })

  return {
    thread: new Thread({
      ...thread,
      forReview,
      lead: leadMark === null ? null : { mark: leadMark },
      group: groupId === null || groupName === null ? null : { id: groupId, name: groupName },
      sideChat: sideChatOf === null ? null : { of: sideChatOf, used },
      place:
        sandboxProvider === null ? localPlace : SandboxPlace.make({ providerId: sandboxProvider }),
      checkout: repository === null || baseBranch === null ? null : { repository, baseBranch },
      usersFolder: usersFolder ? new LocalFolder({ path: folder }) : null,
      sandbox: null,
    }),
    folder,
    forReview,
    branchNaming,
    head: head === null ? null : { commit: head, changed },
    visited,
  }
}

export const withGroup = (
  rows: ReadonlyArray<ThreadRow>,
  joins: (thread: Thread) => boolean,
  group: ThreadGroup | null,
) =>
  rows.map((row) =>
    joins(row.thread) ? { ...row, thread: threadWith(row.thread, { group }) } : row,
  )

export const groupRenamedWith = (
  { thread, branchNaming }: ThreadRow,
  name: string | undefined,
  rows: ReadonlyArray<ThreadRow>,
): ThreadGroup | null => {
  const { group } = thread

  if (name === undefined || group?.name !== thread.name) return null

  const members = rows.filter(({ thread: other }) => other.group?.id === group.id)

  const startedIt =
    members.some(({ thread: { startedBy } }) => startedBy === thread.id) &&
    !members.some(({ thread: { id } }) => id === thread.startedBy)

  const unnamed = Predicate.isTagged(branchNaming, "Naming") && !branchNaming.nameChosen

  return startedIt && unnamed ? { id: group.id, name } : null
}

export const branchesHeldBesides = (
  threadId: string,
  repository: ThreadRepository,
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
