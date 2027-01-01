import type {
  PullRequestWorkspace,
  ReviewDestination,
  ReviewPosition,
  SinceLooked,
} from "@glass/contracts"
import { sameReference } from "@glass/contracts"
import { Equal, Predicate } from "effect"
import type { WorkspaceView } from "./reviewsArea"
import { comparisonToOpenOn } from "./sinceLooked"

export const positionOf = (view: WorkspaceView): ReviewPosition => {
  if (view.tab === "overview") return { tab: "overview" }

  if (view.tab === "changes")
    return { tab: "changes", file: view.file, order: view.changes === "tour" ? "tour" : "path" }

  return { tab: "files", file: view.repositoryFile }
}

const restoreReviewPosition = (
  workspace: PullRequestWorkspace,
  destination: ReviewDestination | undefined,
  since: SinceLooked,
) => {
  if (
    destination === undefined ||
    workspace.viewer.login.toLowerCase() !== destination.login.toLowerCase() ||
    !sameReference(workspace.pullRequest.ref, destination.pullRequest)
  ) {
    return { view: null, notice: null }
  }

  if (!Equal.equals(workspace.revision, destination.revision)) {
    return {
      view: null,
      notice: Predicate.isTagged(since, "NeverLooked")
        ? "This PR changed since you last read it. Opened Overview at its current Revision."
        : null,
    }
  }

  const { position } = destination

  const view: WorkspaceView = {
    tab: position.tab,
    file: null,
    repositoryFile: null,
    changes: "path",
  }

  if (position.tab === "overview") return { view, notice: null }

  if (position.tab === "changes") {
    const exists =
      position.file === null || workspace.files.some(({ path }) => path === position.file)

    return {
      view: { ...view, file: exists ? position.file : null, changes: position.order },
      notice: exists ? null : "The saved file isn't in this diff. Opened Changes from the start.",
    }
  }

  return { view: { ...view, repositoryFile: position.file }, notice: null }
}

export const openingView = (
  workspace: PullRequestWorkspace,
  destination: ReviewDestination | undefined,
  since: SinceLooked,
  current: WorkspaceView,
) => {
  const restored = restoreReviewPosition(workspace, destination, since)
  const view = restored.view ?? current

  const comparison =
    view.changes === "path" ? comparisonToOpenOn(workspace, since, view.file) : null

  if (comparison === null) return { view, notice: restored.notice }

  const opensChanges = restored.view === null && !comparison.lookedAtThisRevision
  const narrowed: WorkspaceView = { ...view, changes: "since" }

  return {
    view: opensChanges ? { ...narrowed, tab: "changes" as const } : narrowed,
    notice: restored.notice,
  }
}

export const reloadedView = (
  workspace: PullRequestWorkspace,
  since: SinceLooked,
  current: WorkspaceView,
): WorkspaceView => {
  if (current.changes === "tour") return current

  return comparisonToOpenOn(workspace, since, null) === null
    ? { ...current, changes: "path" }
    : { ...current, changes: "since", file: null }
}
