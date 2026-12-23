import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { type PullRequestWorkspace, withStatus, requestedReviewerNames } from "@glass/contracts"
import { Option, Stream } from "effect"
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

const watch = (
  pullRequestId: string,
  workspace: PullRequestWorkspace | null,
  shown: Atom.Atom<boolean>,
) =>
  backendRuntime
    .atom((get) => {
      if (!get(shown) || !get(documentVisibleAtom) || !get(backendReachableAtom))
        return Stream.never
      get(focusAtom(pullRequestId))

      return Stream.unwrap(
        Backend.useSync((backend) =>
          backend.WatchPullRequestStatus({
            pullRequestId,
            workspace:
              workspace === null
                ? null
                : {
                    revision: workspace.revision,
                    updatedAt: workspace.updatedAt,
                    requestedReviewers: requestedReviewerNames(workspace.pullRequest.reviewers),
                  },
          }),
        ),
      )
    })
    .pipe(Atom.setIdleTTL(0))

export const inboxStatusAtom = Atom.family((id: string) => watch(id, null, Atom.make(true)))

const empty = Atom.make(AsyncResult.initial())

export function useLiveStatus(workspace: PullRequestWorkspace | null) {
  const background = use(InBackground)
  const [shown] = useState(() => Atom.make(!background))
  const setShown = useAtomSet(shown)

  useEffect(() => setShown(!background), [setShown, background])

  const statusAtom = useMemo(
    () => (workspace === null ? empty : watch(workspace.pullRequest.id, workspace, shown)),
    [workspace, shown],
  )

  const latest = Option.getOrNull(AsyncResult.value(useAtomValue(statusAtom)))
  const status = latest?.status

  const pullRequest = useMemo(() => {
    if (workspace === null) return null

    return status == null ? workspace.pullRequest : withStatus(workspace.pullRequest, status)
  }, [workspace, status])

  return { pullRequest, changed: latest?.changed ?? false }
}
