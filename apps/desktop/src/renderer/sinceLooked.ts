import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type {
  ChangedFile,
  Compared,
  DiffSide,
  PullRequestRef,
  PullRequestWorkspace,
  Revision,
  SinceLooked,
  TourCodeTarget,
} from "@glass/contracts"
import { type FileDiffMetadata, SPLIT_WITH_NEWLINES } from "@pierre/diffs"
import { Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useMemo } from "react"
import { watchBackend } from "./backend"
import { type ChangesLayout, inHunk, layOut, pullRequestCacheScope } from "./changesView"
import { lineCountsOf } from "./LineCounts"
import { daysBetween } from "./recency"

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

const readComparison = (
  { files: whole }: Pick<PullRequestWorkspace, "files">,
  { files: compared, unclearPaths }: Compared,
) => {
  const unclearPathSet = new Set(unclearPaths)
  const unclear = whole.filter(({ path }) => unclearPathSet.has(path))
  const wholeLines = linesIn(whole)

  return {
    files: [...compared, ...unclear],
    unclear: new Set(unclear.map(({ path }) => path)),
    rewritten: wholeLines > 0 && linesIn(compared) >= wholeLines,
  }
}

export const comparisonToOpenOn = (
  workspace: PullRequestWorkspace,
  since: SinceLooked,
  file: string | null,
) => {
  if (!Predicate.isTagged(since, "Compared")) return null

  const { files, rewritten } = readComparison(workspace, since)
  const holdsFile = file === null || files.some(({ path }) => path === file)

  return files.length > 0 && !rewritten && holdsFile ? since : null
}

interface LinePlace {
  readonly path: string
  readonly side: DiffSide
  readonly line: number
}

export interface SinceLook extends ReturnType<typeof readComparison> {
  readonly baseMoved: boolean
  readonly layout: ChangesLayout
  readonly paths: ReadonlySet<string>
  readonly noLongerChanged: ReadonlySet<string>
  readonly unchanged: ReadonlyArray<string>
  readonly isPullRequestLine: (place: LinePlace) => boolean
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
    baseMoved: compared.baseMoved,
    paths,
    layout: layOut(
      files,
      `since:${pullRequestCacheScope(workspace.pullRequest.ref, workspace.revision)}`,
    ),
    noLongerChanged: new Set([...paths].filter((path) => !pullRequestPaths.has(path))),
    unchanged: [...pullRequestPaths].filter((path) => !paths.has(path)),
    isPullRequestLine: ({ path, side, line }) => {
      if (unclear.has(path)) return true

      const diff = whole.diffOf(path)

      return side === "new" && diff !== null && inHunk(diff, side, line)
    },
  }
}

export const holdsPlace = (
  { layout, isPullRequestLine }: SinceLook,
  { path, side, startLine: line }: TourCodeTarget,
) => {
  const diff = layout.diffOf(path)

  return diff !== null && inHunk(diff, side, line) && isPullRequestLine({ path, side, line })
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
  const lines = text.split(SPLIT_WITH_NEWLINES)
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

export const lookedWhen = (lookedAt: Date, now: Date) => {
  const days = daysBetween(lookedAt, now)

  if (days >= 7) return `on ${date.format(lookedAt)}`

  const day = days <= 0 ? "today" : days === 1 ? "yesterday" : weekday.format(lookedAt)

  return `${day} at ${clock.format(lookedAt)}`
}
