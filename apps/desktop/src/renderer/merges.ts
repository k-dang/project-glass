import type { MergeAction, Revision } from "@glass/contracts"
import { Atom } from "effect/reactivity"
import { Backend, backendRuntime } from "./backend"

interface MergeRequest {
  readonly revision: Revision
  readonly action: MergeAction
}

export const mergeAtom = Atom.family((pullRequestId: string) =>
  backendRuntime
    .fn((request: MergeRequest) =>
      Backend.use((backend) => backend.MergePullRequest({ pullRequestId, ...request })),
    )
    .pipe(Atom.keepAlive),
)
