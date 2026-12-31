import {
  BinaryFile,
  ChangedFile,
  NoTextChanges,
  PatchTooLarge,
  FlaggedPlace,
  LineReviewThread,
  LinePlace,
  PullRequestRef,
  PublishedComment,
  Revision,
  TextPatch,
} from "@glass/contracts"
import { DateTime } from "effect"
import { describe, expect, it } from "vite-plus/test"
import {
  type CollapseChoices,
  inHunk,
  isSmallChange,
  itemAt,
  layOut,
  type LineNotes,
  lineNoteAnnotations,
  pullRequestCacheScope,
  toItems,
  toNoteSections,
} from "./changesView"
import type { DraftView } from "./draftSync"
import type { LineNotePlace } from "./lineNotePlace"
import { changedFile, hunks, pullRequestRef, revision } from "../../test/workspace"

const comment = (id: string) =>
  new PublishedComment({
    id,
    author: "hubot",
    avatarUrl: null,
    body: "Why?",
    bodyHtml: "<p>Why?</p>",
    url: "https://github.com/comments/1",
    createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
    reactions: [],
  })

const reviewThread = (path: string, line: number, resolved = false, replies = 0) =>
  new LineReviewThread({
    id: `T-${path}-${line}`,
    path,
    side: "new",
    line,
    resolved,
    comments: [
      comment(`C-${path}-${line}`),
      ...Array.from({ length: replies }, (_, index) => comment(`R-${path}-${line}-${index}`)),
    ],
  })

const draft = (key: string, path: string): LineNotePlace => ({ key, path, side: "new", line: 2 })

const none = new Map<string, boolean>()

const lineNotes = (some: Partial<LineNotes> = {}): LineNotes => ({
  reviewThreads: [],
  drafts: [],
  asks: [],
  ...some,
})

const notesOf = (some: Partial<LineNotes> = {}) => lineNoteAnnotations(lineNotes(some))

const choose = (
  opened: ReadonlyMap<string, boolean> = none,
  all: CollapseChoices["all"] = "expanded",
  collapsedWhenSuggested: ReadonlySet<string> = new Set(),
): CollapseChoices => ({ opened, all, collapsedWhenSuggested })

const redrawn = (before: ReturnType<typeof toItems>, after: ReturnType<typeof toItems>) =>
  after.filter((item, index) => item.version !== before[index]!.version).map((item) => item.id)

const rename = (patch: string | null) =>
  new ChangedFile({
    path: "new.ts",
    previousPath: "old.ts",
    changeType: "renamed",
    additions: patch === null ? 0 : 1,
    deletions: patch === null ? 0 : 1,
    patch: patch === null ? NoTextChanges.make({}) : TextPatch.make({ hunks: patch }),
  })

const filesChanging = (count: number, additions: number, deletions: number) =>
  Array.from(
    { length: count },
    (_, index) =>
      new ChangedFile({
        path: `${index}.ts`,
        previousPath: null,
        changeType: "modified",
        additions,
        deletions,
        patch: TextPatch.make({ hunks }),
      }),
  )

describe("isSmallChange", () => {
  it("takes up to 5 files and 100 added and deleted lines together", () => {
    expect(isSmallChange(filesChanging(5, 12, 8))).toBe(true)
    expect(isSmallChange(filesChanging(6, 1, 1))).toBe(false)
    expect(isSmallChange(filesChanging(1, 60, 41))).toBe(false)
  })

  it("leaves out changes holding a diff too large to show", () => {
    expect(isSmallChange([changedFile("a.ts", PatchTooLarge.make({}))])).toBe(false)
    expect(isSmallChange([changedFile("a.png", BinaryFile.make({}))])).toBe(true)
  })
})

describe("layOut", () => {
  it("produces deterministic highlight keys that isolate files, edits, and scopes", () => {
    const scope = pullRequestCacheScope(pullRequestRef, revision)
    const { files } = layOut([changedFile("a.ts"), changedFile("b.ts")], scope)
    const keys = files.map(({ fileDiff }) => fileDiff.cacheKey)

    expect(keys).toEqual([expect.stringMatching(/\S/), expect.stringMatching(/\S/)])
    expect(new Set(keys).size).toBe(2)
    expect(toItems(files, notesOf(), choose())[0]!.fileDiff.cacheKey).toBe(keys[0])

    const revisited = layOut([changedFile("a.ts"), changedFile("b.ts")], scope)

    expect(revisited.files.map(({ fileDiff }) => fileDiff.cacheKey)).toEqual(keys)

    const reloaded = layOut(
      [changedFile("a.ts", TextPatch.make({ hunks: hunks.replace("+B", "+C") }))],
      scope,
    )

    expect(reloaded.files[0]!.fileDiff.cacheKey).not.toBe(keys[0])

    const nextRevision = pullRequestCacheScope(
      pullRequestRef,
      new Revision({ base: revision.base, head: "h2" }),
    )

    expect(layOut([changedFile("a.ts")], nextRevision).files[0]!.fileDiff.cacheKey).not.toBe(
      keys[0],
    )

    const otherPullRequest = pullRequestCacheScope(
      new PullRequestRef({ owner: pullRequestRef.owner, repo: pullRequestRef.repo, number: 43 }),
      revision,
    )

    expect(layOut([changedFile("a.ts")], otherPullRequest).files[0]!.fileDiff.cacheKey).not.toBe(
      keys[0],
    )
  })

  it("distinguishes a pure rename from a renamed file with GitHub hunks", () => {
    const pure = layOut([rename(null)]).files[0]!
    const edited = layOut([rename(hunks)]).files[0]!

    expect(pure.fileDiff).toMatchObject({
      type: "rename-pure",
      prevName: "old.ts",
      name: "new.ts",
      hunks: [],
    })
    expect(edited.fileDiff).toMatchObject({
      type: "rename-changed",
      prevName: "old.ts",
      name: "new.ts",
    })
    expect(inHunk(edited.fileDiff, "new", 2)).toBe(true)
  })

  it("orders the diffs as the tree lists them, folders first", () => {
    const { tree, files } = layOut(
      ["README.md", "src/b.ts", "src.ts", "src/lib/a.ts", "docs/guide.md"].map((path) =>
        changedFile(path),
      ),
    )

    const order = ["docs/guide.md", "src/lib/a.ts", "src/b.ts", "README.md", "src.ts"]

    expect(tree.paths).toEqual(order)
    expect(files.map((entry) => entry.file.path)).toEqual(order)
  })
})

describe("toItems", () => {
  const { files } = layOut([changedFile("a.ts"), changedFile("b.ts"), changedFile("c.ts")])
  const plain = toItems(files, notesOf(), choose())

  it("redraws only the file whose Drafts, Review threads, Replies, resolution or collapse changed", () => {
    const started = toItems(files, notesOf({ drafts: [draft("1", "b.ts")] }), choose())

    expect(redrawn(plain, started)).toEqual(["b.ts"])
    expect(redrawn(started, plain)).toEqual(["b.ts"])

    const one = toItems(files, notesOf({ reviewThreads: [reviewThread("a.ts", 2)] }), choose())

    const two = toItems(
      files,
      notesOf({ reviewThreads: [reviewThread("a.ts", 2), reviewThread("c.ts", 1)] }),
      choose(),
    )

    expect(redrawn(one, two)).toEqual(["c.ts"])

    const replied = toItems(
      files,
      notesOf({ reviewThreads: [reviewThread("a.ts", 2, false, 1), reviewThread("c.ts", 1)] }),
      choose(),
    )

    const resolved = toItems(
      files,
      notesOf({ reviewThreads: [reviewThread("a.ts", 2, true), reviewThread("c.ts", 1)] }),
      choose(),
    )

    expect(redrawn(two, replied)).toEqual(["a.ts"])
    expect(redrawn(two, resolved)).toEqual(["a.ts"])

    const closed = toItems(files, notesOf(), choose(new Map([["a.ts", false]])))

    expect(redrawn(plain, closed)).toEqual(["a.ts"])
    expect(closed.map((item) => item.collapsed)).toEqual([true, false, false])
  })

  it("redraws a moved annotation with the same key and a new patch with the same path", () => {
    const place = draft("one", "b.ts")
    const before = toItems(files, notesOf({ drafts: [place] }), choose())
    const moved = toItems(files, notesOf({ drafts: [{ ...place, line: 3 }] }), choose())

    const reloaded = layOut([
      changedFile("a.ts", TextPatch.make({ hunks: hunks.replace("+B", "+C") })),
    ])

    const updated = toItems(
      [...reloaded.files, ...files.slice(1)],
      notesOf({ drafts: [place] }),
      choose(),
    )

    expect(redrawn(before, moved)).toEqual(["b.ts"])
    expect(redrawn(before, updated)).toEqual(["a.ts"])
  })

  it("places Review threads and Drafts under their lines", () => {
    const [a, b] = toItems(
      files,
      notesOf({ reviewThreads: [reviewThread("a.ts", 3)], drafts: [draft("1", "a.ts")] }),
      choose(),
    )

    expect(a!.annotations).toEqual([
      {
        side: "additions",
        lineNumber: 3,
        metadata: expect.objectContaining({ type: "reviewThread" }),
      },
      { side: "additions", lineNumber: 2, metadata: { type: "draft", key: "1" } },
    ])
    expect(b!.annotations).toEqual([])
  })
})

const suggested = (opened: ReadonlyMap<string, boolean>, all: CollapseChoices["all"]) =>
  toItems(
    layOut([changedFile("a.ts"), changedFile("b.ts")]).files,
    notesOf(),
    choose(opened, all, new Set(["b.ts"])),
  ).map((item) => item.collapsed)

describe("collapsed", () => {
  const { files } = layOut([changedFile("a.ts"), changedFile("b.png", BinaryFile.make({}))])

  const collapsed = (opened: ReadonlyMap<string, boolean>, all?: CollapseChoices["all"]) =>
    toItems(files, notesOf(), choose(opened, all)).map((item) => item.collapsed)

  it("applies global and per-file collapse choices while keeping placeholders collapsed", () => {
    expect(collapsed(none, "collapsed")).toEqual([true, true])
    expect(collapsed(none, "expanded")).toEqual([false, true])
    expect(collapsed(new Map([["a.ts", true]]), "collapsed")).toEqual([false, true])
    expect(collapsed(new Map([["b.png", true]]))).toEqual([false, true])
  })

  it("starts the suggested files collapsed until the user collapses or expands every file", () => {
    expect(suggested(none, "suggested")).toEqual([false, true])
    expect(suggested(new Map([["b.ts", true]]), "suggested")).toEqual([false, false])
    expect(suggested(none, "expanded")).toEqual([false, false])
  })
})

describe("inHunk", () => {
  const { fileDiff } = layOut([
    changedFile("a.ts", TextPatch.make({ hunks: "@@ -10,2 +20,3 @@\n a\n-b\n+B\n+C" })),
  ]).files[0]!

  it.each([
    ["old", 10, 11],
    ["new", 20, 22],
  ] as const)("takes only lines in the %s side's hunks", (side, start, end) => {
    expect(inHunk(fileDiff, side, start - 1)).toBe(false)
    expect(inHunk(fileDiff, side, start)).toBe(true)
    expect(inHunk(fileDiff, side, end)).toBe(true)
    expect(inHunk(fileDiff, side, end + 1)).toBe(false)
  })
})

const view = (key: string, path: string, place: DraftView["place"]): DraftView => ({
  key,
  path,
  place,
  body: "Hm",
  feedback: { type: "draft" },
  local: false,
  deleting: false,
})

const summary = (sections: ReturnType<typeof toNoteSections>) =>
  sections.map(({ path, notes }) => [
    path,
    notes.map((note) =>
      note.type === "reviewThread" ? `T${note.reviewThread.line}` : `D:${note.draft.key}`,
    ),
  ])

describe("toNoteSections", () => {
  const shown = ["src/lib/c.ts", "src/b.ts", "a.ts"]

  it("groups notes by file in the diffs' order, each file's notes by line", () => {
    const sections = toNoteSections(
      shown,
      [reviewThread("a.ts", 9), reviewThread("src/b.ts", 4), reviewThread("a.ts", 2)],
      [view("1", "a.ts", LinePlace.make({ side: "new", line: 5 }))],
    )

    expect(summary(sections)).toEqual([
      ["src/b.ts", ["T4"]],
      ["a.ts", ["T2", "D:1", "T9"]],
    ])
  })

  it("lists Flagged drafts after their file's lines, and files the diffs don't show last", () => {
    const flagged = FlaggedPlace.make({ originalLine: 3, diffHunk: "" })

    const sections = toNoteSections(
      shown,
      [reviewThread("a.ts", 7)],
      [view("1", "gone.ts", flagged), view("2", "a.ts", flagged)],
    )

    expect(summary(sections)).toEqual([
      ["a.ts", ["T7", "D:2"]],
      ["gone.ts", ["D:1"]],
    ])
  })
})

describe("itemAt", () => {
  const tops = new Map([
    ["a", 0],
    ["b", 100],
    ["c", 250],
  ])

  const at = (offset: number) =>
    itemAt(
      [...tops.keys()].map((id) => ({ id })),
      offset,
      (id) => tops.get(id),
    )?.id

  it("finds the item an offset falls in, from its first pixel on", () => {
    expect([0, 99, 100, 180, 250, 9000].map(at)).toEqual(["a", "a", "b", "b", "c", "c"])
  })

  it("finds nothing in an empty list", () => {
    expect(itemAt([], 0, () => undefined)).toBeUndefined()
  })
})
