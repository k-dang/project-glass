import type {
  ChangedFile,
  Compared,
  PullRequestRef,
  PullRequestWorkspace,
  Revision,
  SinceLooked,
} from "@glass/contracts"
import { Predicate } from "effect"
import { Atom } from "effect/reactivity"
import { watchBackend } from "./backend"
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

export const readComparison = (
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

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" })

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long" })

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" })

export const lookedWhen = (lookedAt: Date, now: Date) => {
  const days = daysBetween(lookedAt, now)

  if (days >= 7) return `on ${date.format(lookedAt)}`

  const day = days <= 0 ? "today" : days === 1 ? "yesterday" : weekday.format(lookedAt)

  return `${day} at ${clock.format(lookedAt)}`
}
