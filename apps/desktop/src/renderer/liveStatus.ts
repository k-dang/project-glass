import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type PullRequestWorkspace,
  requestedReviewerNames,
  type SavedDescription,
  withDescription,
  withStatus,
} from "@glass/contracts"
import { DateTime, Option, Stream } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { use, useEffect, useMemo, useState } from "react"
import { Backend, backendRuntime, backendReachableAtom } from "./backend"
import { documentVisibleAtom } from "./documentVisible"
import { InBackground } from "./inBackground"

export const refreshStatusAtom = backendRuntime.fn(
  (pullRequestId: string) =>
    Backend.use((backend) => backend.RefreshPullRequestStatus({ pullRequestId })),
  { concurrent: true },
)

const focusAtom = Atom.family((pullRequestId: string) =>
  Atom.make((get) => {
    const focus = () => {
      if (document.visibilityState === "visible") get.set(refreshStatusAtom, pullRequestId)
    }

    window.addEventListener("focus", focus)
    get.addFinalizer(() => window.removeEventListener("focus", focus))

    return true
  }).pipe(Atom.setIdleTTL(0)),
)

const watch = (workspace: PullRequestWorkspace, shown: Atom.Atom<boolean>) =>
  backendRuntime
    .atom((get) => {
      if (!get(shown) || !get(documentVisibleAtom) || !get(backendReachableAtom))
        return Stream.never
      const pullRequestId = workspace.pullRequest.id
      get(focusAtom(pullRequestId))

      return Stream.unwrap(
        Backend.useSync((backend) =>
          backend.WatchPullRequestStatus({
            pullRequestId,
            workspace: {
              revision: workspace.revision,
              updatedAt: workspace.updatedAt,
              requestedReviewers: requestedReviewerNames(workspace.pullRequest.reviewers),
            },
          }),
        ),
      )
    })
    .pipe(Atom.setIdleTTL(0))

interface DescriptionSave {
  readonly saved: SavedDescription
  readonly editedWorkspace: WeakRef<PullRequestWorkspace>
}

export const descriptionSaveAtom = Atom.family((_pullRequestId: string) =>
  Atom.make<DescriptionSave | null>(null).pipe(Atom.keepAlive),
)

const withSavedDescription = (workspace: PullRequestWorkspace, save: DescriptionSave | null) => {
  const { pullRequest, updatedAt } = workspace

  if (save === null) return pullRequest

  const readBeforeSave =
    save.editedWorkspace.deref() === workspace ||
    DateTime.isLessThan(updatedAt, save.saved.updatedAt)

  return readBeforeSave ? withDescription(pullRequest, save.saved) : pullRequest
}

const empty = Atom.make(AsyncResult.initial())

export function useLivePullRequest(workspace: PullRequestWorkspace | null) {
  const background = use(InBackground)
  const [shown] = useState(() => Atom.make(!background))
  const setShown = useAtomSet(shown)

  useEffect(() => setShown(!background), [setShown, background])

  const statusAtom = useMemo(
    () => (workspace === null ? empty : watch(workspace, shown)),
    [workspace, shown],
  )

  const latest = Option.getOrNull(AsyncResult.value(useAtomValue(statusAtom)))
  const status = latest?.status

  const descriptionSave = useAtomValue(descriptionSaveAtom(workspace?.pullRequest.id ?? ""))

  const pullRequest = useMemo(() => {
    if (workspace === null) return null

    const loaded = withSavedDescription(workspace, descriptionSave)

    return status == null ? loaded : withStatus(loaded, status)
  }, [workspace, status, descriptionSave])

  return { pullRequest, liveState: status?.state, changed: latest?.changed ?? false }
}
