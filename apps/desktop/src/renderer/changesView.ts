import {
  type ChangedFile,
  type DiffSide,
  type LineReviewThread,
  type PullRequestRef,
  referenceText,
  type Revision,
} from "@glass/contracts"
import {
  type AnnotationSide,
  type CodeViewDiffItem,
  type DiffLineAnnotation,
  type FileDiffMetadata,
  processFile,
} from "@pierre/diffs"
import { type FileTreePreparedInput, prepareFileTreeInput } from "@pierre/trees"
import { Match, Predicate } from "effect"
import type { DraftView } from "./draftSync"
import { lineCountsOf } from "./LineCounts"
import type { LineNotePlace } from "./lineNotePlace"

export type LineNote =
  | { readonly type: "reviewThread"; readonly reviewThread: LineReviewThread }
  | { readonly type: "draft"; readonly key: string }
  | { readonly type: "ask"; readonly key: string }

export interface ParsedFile {
  readonly file: ChangedFile
  readonly fileDiff: FileDiffMetadata
  readonly placeholder: string | null
}

export const pullRequestCacheScope = (pullRequest: PullRequestRef, revision: Revision) =>
  `${referenceText(pullRequest)}@${revision.base}...${revision.head}`

const cacheKeyOf = (scope: string | undefined, path: string, diffText: string) => {
  let primary = 0x811c9dc5
  let secondary = 0x050c5d1f

  for (let index = 0; index < diffText.length; index++) {
    const code = diffText.charCodeAt(index)
    primary = Math.imul(primary ^ code, 0x01000193)
    secondary = Math.imul(secondary ^ (code + index), 0x01000193)
  }

  const hash = `${(primary >>> 0).toString(36)}-${(secondary >>> 0).toString(36)}-${diffText.length.toString(36)}`

  return scope === undefined
    ? `diff:${JSON.stringify([path, hash])}`
    : `diff:${JSON.stringify([scope, path, hash])}`
}

const toFileDiff = (
  file: ChangedFile,
  hunks: string | null,
  scope?: string,
): FileDiffMetadata | undefined => {
  const oldPath = file.previousPath ?? file.path
  const header = [`diff --git a/${oldPath} b/${file.path}`]

  if (file.changeType === "added") header.push("new file mode 100644")

  if (file.changeType === "deleted") header.push("deleted file mode 100644")

  if (file.changeType === "renamed") {
    const similarity = hunks === null ? 100 : 50
    header.push(
      `similarity index ${similarity}%`,
      `rename from ${oldPath}`,
      `rename to ${file.path}`,
    )
  }

  if (hunks !== null) {
    header.push(
      file.changeType === "added" ? "--- /dev/null" : `--- a/${oldPath}`,
      file.changeType === "deleted" ? "+++ /dev/null" : `+++ b/${file.path}`,
      hunks,
    )
  }

  const diffText = `${header.join("\n")}\n`

  return processFile(diffText, {
    isGitDiff: true,
    cacheKey: cacheKeyOf(scope, file.path, diffText),
  })
}

const patchContent = Match.type<ChangedFile["patch"]>().pipe(
  Match.tagsExhaustive({
    TextPatch: ({ hunks }) => ({ hunks, placeholder: null }),
    BinaryFile: () => ({ hunks: null, placeholder: "Binary file not shown" }),
    PatchTooLarge: () => ({ hunks: null, placeholder: "Diff too large to show" }),
    EmptyFile: () => ({ hunks: null, placeholder: "Empty file" }),
    NoTextChanges: () => ({ hunks: null, placeholder: "No text changes" }),
  }),
)

const parse = (file: ChangedFile, scope?: string): ReadonlyArray<ParsedFile> => {
  const { hunks, placeholder } = patchContent(file.patch)
  const fileDiff = toFileDiff(file, hunks, scope)

  if (fileDiff !== undefined) return [{ file, fileDiff, placeholder }]

  const bare = toFileDiff(file, null, scope)

  return bare === undefined
    ? []
    : [{ file, fileDiff: bare, placeholder: "Glass couldn't read this diff" }]
}

export interface ChangesLayout {
  readonly tree: FileTreePreparedInput
  readonly files: ReadonlyArray<ParsedFile>
  readonly diffOf: (path: string) => FileDiffMetadata | null
}

export const layOut = (changed: ReadonlyArray<ChangedFile>, scope?: string): ChangesLayout => {
  const parsed = changed.flatMap((file) => parse(file, scope))
  const tree = prepareFileTreeInput(parsed.map((entry) => entry.file.path))
  const byPath = new Map(parsed.map((entry) => [entry.file.path, entry]))
  const files = tree.paths.flatMap((path) => byPath.get(path) ?? [])

  const shown = new Map(
    files.flatMap((entry) =>
      entry.placeholder === null ? [[entry.file.path, entry.fileDiff] as const] : [],
    ),
  )

  return { tree, files, diffOf: (path) => shown.get(path) ?? null }
}

export const shownRanges = (fileDiff: FileDiffMetadata, side: DiffSide) =>
  fileDiff.hunks.map((hunk) =>
    side === "new"
      ? { first: hunk.additionStart, count: hunk.additionCount, index: hunk.additionLineIndex }
      : { first: hunk.deletionStart, count: hunk.deletionCount, index: hunk.deletionLineIndex },
  )

export const hunkHolding = (fileDiff: FileDiffMetadata, side: DiffSide, line: number) =>
  shownRanges(fileDiff, side).findIndex(({ first, count }) => line >= first && line < first + count)

export const inHunk = (fileDiff: FileDiffMetadata, side: DiffSide, line: number) =>
  hunkHolding(fileDiff, side, line) !== -1

export interface CollapseChoices {
  readonly opened: ReadonlyMap<string, boolean>
  readonly all: "suggested" | "collapsed" | "expanded"
  readonly collapsedWhenSuggested: ReadonlySet<string>
}

export const noneCollapsedWhenSuggested: ReadonlySet<string> = new Set()

const SMALL_CHANGE_FILES = 5

const SMALL_CHANGE_LINES = 100

export const isSmallChange = (files: ReadonlyArray<ChangedFile>) => {
  const { additions, deletions } = lineCountsOf(files)

  return (
    files.length <= SMALL_CHANGE_FILES &&
    additions + deletions <= SMALL_CHANGE_LINES &&
    !files.some(({ patch }) => Predicate.isTagged(patch, "PatchTooLarge"))
  )
}

const isCollapsed = (entry: ParsedFile, choices: CollapseChoices) => {
  const { path } = entry.file
  const opened = choices.opened.get(path)

  if (entry.placeholder !== null) return true

  if (opened !== undefined) return !opened

  if (choices.all === "suggested") return choices.collapsedWhenSuggested.has(path)

  return choices.all === "collapsed"
}

export const annotationSides: Record<DiffSide, AnnotationSide> = {
  old: "deletions",
  new: "additions",
}

export const sideOf = (side: AnnotationSide | undefined): DiffSide =>
  side === "deletions" ? "old" : "new"

export const groupByPath = <A>(values: ReadonlyArray<A>, pathOf: (value: A) => string) => {
  const byPath = new Map<string, Array<A>>()

  for (const value of values) {
    const path = pathOf(value)
    const group = byPath.get(path)

    if (group === undefined) byPath.set(path, [value])
    else group.push(value)
  }

  return byPath
}

export interface LineNotes {
  readonly reviewThreads: ReadonlyArray<LineReviewThread>
  readonly drafts: ReadonlyArray<LineNotePlace>
  readonly asks: ReadonlyArray<LineNotePlace>
}

const notesOn = (notes: LineNotes) => {
  const reviewThreads = groupByPath(notes.reviewThreads, (reviewThread) => reviewThread.path)
  const drafts = groupByPath(notes.drafts, (draft) => draft.path)
  const asks = groupByPath(notes.asks, (ask) => ask.path)

  return (path: string): LineNotes => ({
    reviewThreads: reviewThreads.get(path) ?? [],
    drafts: drafts.get(path) ?? [],
    asks: asks.get(path) ?? [],
  })
}

const annotationsOf = (notes: LineNotes): Array<DiffLineAnnotation<LineNote>> => [
  ...notes.reviewThreads.map((reviewThread): DiffLineAnnotation<LineNote> => ({
    side: annotationSides[reviewThread.side],
    lineNumber: reviewThread.line,
    metadata: { type: "reviewThread", reviewThread },
  })),
  ...notes.drafts.map(({ key, side, line }): DiffLineAnnotation<LineNote> => ({
    side: annotationSides[side],
    lineNumber: line,
    metadata: { type: "draft", key },
  })),
  ...notes.asks.map(({ key, side, line }): DiffLineAnnotation<LineNote> => ({
    side: annotationSides[side],
    lineNumber: line,
    metadata: { type: "ask", key },
  })),
]

export const lineNoteAnnotations = (notes: LineNotes) => {
  const notesFor = notesOn(notes)

  return (path: string) => annotationsOf(notesFor(path))
}

export const itemVersion = (text: string) => {
  let value = 0x811c9dc5

  for (let index = 0; index < text.length; index++) {
    value = Math.imul(value ^ text.charCodeAt(index), 0x01000193)
  }

  return value >>> 0
}

export const itemAt = <T extends { readonly id: string }>(
  items: ReadonlyArray<T>,
  offset: number,
  topOf: (id: string) => number | undefined,
) => {
  let low = 0
  let high = items.length - 1

  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    const item = items[middle]
    const top = (item && topOf(item.id)) ?? Infinity

    if (top <= offset) low = middle
    else high = middle - 1
  }

  return items[low]
}

export const toItems = <M>(
  files: ReadonlyArray<ParsedFile>,
  annotationsFor: (path: string) => Array<DiffLineAnnotation<M>>,
  choices: CollapseChoices,
  leads: ReadonlyMap<string, number> = new Map(),
) =>
  files.map((entry): CodeViewDiffItem<M> => {
    const { path } = entry.file
    const annotations = annotationsFor(path)
    const collapsed = isCollapsed(entry, choices)
    const lead = leads.get(path)

    const item: CodeViewDiffItem<M> = {
      type: "diff",
      id: path,
      fileDiff: entry.fileDiff,
      annotations,
      collapsed,
      version: itemVersion(JSON.stringify([entry.fileDiff.cacheKey, collapsed, lead, annotations])),
    }

    if (lead !== undefined) item.lead = lead

    return item
  })

export type ListedNote =
  | { readonly type: "reviewThread"; readonly reviewThread: LineReviewThread }
  | { readonly type: "draft"; readonly draft: DraftView }

interface NoteSection {
  readonly path: string
  readonly notes: ReadonlyArray<ListedNote>
}

export interface ShowNote {
  readonly file: (path: string) => void
  readonly line: (path: string, side: DiffSide, line: number) => void
}

const noteLine = (note: ListedNote) => {
  if (note.type === "reviewThread") return note.reviewThread.line

  const { place } = note.draft

  return Predicate.isTagged(place, "LinePlace") ? place.line : Number.MAX_SAFE_INTEGER
}

export const toNoteSections = (
  shown: ReadonlyArray<string>,
  reviewThreads: ReadonlyArray<LineReviewThread>,
  drafts: ReadonlyArray<DraftView>,
): Array<NoteSection> => {
  const byPath = groupByPath<ListedNote>(
    [
      ...reviewThreads.map((reviewThread): ListedNote => ({ type: "reviewThread", reviewThread })),
      ...drafts.map((draft): ListedNote => ({ type: "draft", draft })),
    ],
    (note) => (note.type === "reviewThread" ? note.reviewThread.path : note.draft.path),
  )

  const shownSet = new Set(shown)
  const others = [...byPath.keys()].filter((path) => !shownSet.has(path)).toSorted()

  return [...shown, ...others].flatMap((path) => {
    const notes = byPath.get(path)

    return notes === undefined
      ? []
      : [{ path, notes: notes.toSorted((a, b) => noteLine(a) - noteLine(b)) }]
  })
}
