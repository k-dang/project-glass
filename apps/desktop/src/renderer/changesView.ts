import type { ChangedFile, DiffSide, LineReviewThread } from "@glass/contracts"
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

// WARNING: Diffs reads file names and change type from a git file header, which GitHub's hunks omit.
const toFileDiff = (file: ChangedFile, hunks: string | null): FileDiffMetadata | undefined => {
  const oldPath = file.previousPath ?? file.path
  const header = [`diff --git a/${oldPath} b/${file.path}`]

  if (file.changeType === "added") header.push("new file mode 100644")

  if (file.changeType === "deleted") header.push("deleted file mode 100644")

  // WARNING: In Git-diff mode, Diffs recognizes a rename only by its similarity header (100% means unchanged).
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

  return processFile(`${header.join("\n")}\n`, {
    isGitDiff: true,
    cacheKey: crypto.randomUUID(),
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

const parse = (file: ChangedFile): ReadonlyArray<ParsedFile> => {
  const { hunks, placeholder } = patchContent(file.patch)
  const fileDiff = toFileDiff(file, hunks)

  if (fileDiff !== undefined) return [{ file, fileDiff, placeholder }]

  const bare = toFileDiff(file, null)

  return bare === undefined
    ? []
    : [{ file, fileDiff: bare, placeholder: "Glass couldn't read this diff" }]
}

export interface ChangesLayout {
  readonly tree: FileTreePreparedInput
  readonly files: ReadonlyArray<ParsedFile>
  readonly diffOf: (path: string) => FileDiffMetadata | null
}

export const layOut = (changed: ReadonlyArray<ChangedFile>): ChangesLayout => {
  const parsed = changed.flatMap(parse)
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

export interface FileAnnotations<M> {
  readonly annotations: Array<DiffLineAnnotation<M>>
  readonly drawn: unknown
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

  return (path: string): FileAnnotations<LineNote> => {
    const fileNotes = notesFor(path)

    return {
      annotations: annotationsOf(fileNotes),
      drawn: [
        fileNotes.reviewThreads.map(({ id, resolved, comments }) => [
          id,
          resolved,
          comments.map((comment) => [comment.id, comment.bodyHtml]),
        ]),
        fileNotes.drafts.map((draft) => draft.key),
        fileNotes.asks.map((ask) => ask.key),
      ],
    }
  }
}

const hash = (text: string) => {
  let value = 0x811c9dc5

  for (let index = 0; index < text.length; index++) {
    value = Math.imul(value ^ text.charCodeAt(index), 0x01000193)
  }

  return value >>> 0
}

// WARNING: Diffs accepts controlled item-data updates only when the item's version changes.
export const toItems = <M>(
  files: ReadonlyArray<ParsedFile>,
  annotationsFor: (path: string) => FileAnnotations<M>,
  choices: CollapseChoices,
  leads: ReadonlyMap<string, number> = new Map(),
) =>
  files.map((entry): CodeViewDiffItem<M> => {
    const { path } = entry.file
    const { annotations, drawn } = annotationsFor(path)
    const collapsed = isCollapsed(entry, choices)
    const lead = leads.get(path)

    const item: CodeViewDiffItem<M> = {
      type: "diff",
      id: path,
      fileDiff: entry.fileDiff,
      annotations,
      collapsed,
      version: hash(JSON.stringify([collapsed, lead, drawn])),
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
