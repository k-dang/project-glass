import {
  type MergeAction,
  type PullRequestRef,
  referenceKey,
  type Revision,
} from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { Atom } from "effect/reactivity"
import { Backend, backendRuntime } from "./backend"

export const sentMergesAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive)

export const mergePauseAtom = Atom.fn(() => Effect.sleep("1 second")).pipe(Atom.keepAlive)

interface MergeRequest {
  readonly pullRequest: PullRequestRef
  readonly revision: Revision
  readonly action: MergeAction
}

export const mergeAtom = Atom.family((pullRequestId: string) =>
  backendRuntime
    .fn((request: MergeRequest, get) => {
      const merge = Backend.use((backend) =>
        backend.MergePullRequest({ pullRequestId, ...request }),
      )

      if (!Predicate.isTagged(request.action, "Merge")) return merge

      const key = referenceKey(request.pullRequest)

      return Effect.sync(() => {
        get.registry.update(sentMergesAtom, (sent) => new Set(sent).add(key))
        get.set(mergePauseAtom, undefined)
      }).pipe(
        Effect.andThen(merge),
        Effect.onError(() =>
          Effect.sync(() =>
            get.registry.update(
              sentMergesAtom,
              (sent) => new Set([...sent].filter((other) => other !== key)),
            ),
          ),
        ),
      )
    })
    .pipe(Atom.keepAlive),
)
