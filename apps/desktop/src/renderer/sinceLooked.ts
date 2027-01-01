import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type {
  ChangedFile,
  Compared,
  DiffSide,
  PullRequestRef,
  PullRequestWorkspace,
  Revision,
} from "@glass/contracts"
import type { FileDiffMetadata } from "@pierre/diffs"
import { Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useMemo } from "react"
import { watchBackend } from "./backend"
import { type ChangesLayout, inHunk, layOut, pullRequestCacheScope } from "./changesView"
import { lineCountsOf } from "./LineCounts"

interface ShownRevision {
  readonly pullRequest: PullRequestRef
  readonly revision: Revision
}

const KEPT_MS = 5 * 60_000

export const sinceLookedAtom = Atom.family((shown: ShownRevision) =>
  watchBackend((backend) => backend.WatchSinceLooked(shown)).pipe(Atom.setIdleTTL(KEPT_MS)),
)

const linesIn = (files: ReadonlyArray<ChangedFile>) => {
  const { additions, deletions } = lineCountsOf(files)

  return additions + deletions
}

export const readComparison = (
  { files: whole }: Pick<PullRequestWorkspace, "files">,
  { files: compared, unclearPaths }: Compared,
) => {
  const unclearPathSet = new Set(unclearPaths)
  const unclear = whole.filter(({ path }) => unclearPathSet.has(path))
  const lines = linesIn(compared)

  return {
    files: [...compared, ...unclear],
    unclear: new Set(unclear.map(({ path }) => path)),
    rewritten: lines > 0 && lines >= linesIn(whole),
  }
}

export interface SinceLook extends ReturnType<typeof readComparison> {
  readonly compared: Compared
  readonly layout: ChangesLayout
  readonly noLongerChanged: ReadonlySet<string>
  readonly unchanged: ReadonlyArray<string>
  readonly isPullRequestLine: (path: string, side: DiffSide, line: number) => boolean
}

const sinceLook = (
  workspace: PullRequestWorkspace,
  whole: ChangesLayout,
  compared: Compared,
): SinceLook => {
  const comparison = readComparison(workspace, compared)
  const { files, unclear } = comparison
  const paths = new Set(files.map(({ path }) => path))
  const pullRequestPaths = new Set(workspace.files.map(({ path }) => path))

  return {
    ...comparison,
    compared,
    layout: layOut(
      files,
      `since:${pullRequestCacheScope(workspace.pullRequest.ref, workspace.revision)}`,
    ),
    noLongerChanged: new Set([...paths].filter((path) => !pullRequestPaths.has(path))),
    unchanged: [...pullRequestPaths].filter((path) => !paths.has(path)),
    isPullRequestLine: (path, side, line) => {
      if (unclear.has(path)) return true

      const diff = whole.diffOf(path)

      return side === "new" && diff !== null && inHunk(diff, side, line)
    },
  }
}

export const useSinceLooked = (workspace: PullRequestWorkspace, whole: ChangesLayout) => {
  const atom = sinceLookedAtom({
    pullRequest: workspace.pullRequest.ref,
    revision: workspace.revision,
  })

  const state = Option.getOrNull(AsyncResult.value(useAtomValue(atom)))
  const retry = useAtomRefresh(atom)
  const compared = state !== null && Predicate.isTagged(state, "Compared") ? state : null

  const look = useMemo(
    () => (compared === null ? null : sinceLook(workspace, whole, compared)),
    [workspace, whole, compared],
  )

  return { state, look, retry }
}

export const withoutChanges = (
  text: string,
  { hunks, deletionLines }: Pick<FileDiffMetadata, "hunks" | "deletionLines">,
) => {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const before: Array<string> = []
  let next = 0

  for (const hunk of hunks) {
    const start = hunk.additionCount === 0 ? hunk.additionStart : hunk.additionStart - 1

    before.push(
      ...lines.slice(next, start),
      ...deletionLines.slice(hunk.deletionLineIndex, hunk.deletionLineIndex + hunk.deletionCount),
    )

    next = start + hunk.additionCount
  }

  return [...before, ...lines.slice(next)].join("")
}

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" })

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long" })

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" })

const DAY_MS = 86_400_000

export const lookedWhen = (lookedAt: Date, now: Date) => {
  const midnight = new Date(now).setHours(0, 0, 0, 0)
  const days = Math.ceil((midnight - lookedAt.getTime()) / DAY_MS)

  if (days >= 7) return `on ${date.format(lookedAt)}`

  const day = days <= 0 ? "today" : days === 1 ? "yesterday" : weekday.format(lookedAt)

  return `${day} at ${clock.format(lookedAt)}`
}
