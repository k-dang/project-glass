import { assert, describe, it } from "@effect/vitest"
import {
  type Highlights,
  PIN_HIGHLIGHT_TOOL,
  ToolCallPart,
  UNPIN_HIGHLIGHT_TOOL,
} from "@glass/contracts"
import { Effect, type Schema } from "effect"
import { rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { callsFrom, glassCall, settled, threadsFixture } from "../test/threadsFixture"
import { until } from "../test/until"
import { filesNamedIn, highlightsOf } from "./Highlights"

const call = (
  name: string,
  input: Schema.JsonObject,
  status: "done" | "failed" = "done",
  turnId = "turn-1",
) => ({
  turnId,
  call: ToolCallPart.make({
    toolCallId: name,
    name,
    inputSummary: "",
    input: JSON.stringify(input),
    output: "",
    status,
    parentToolCallId: null,
  }),
})

const pin = (input: Readonly<Record<string, string>>, status?: "failed", turnId?: string) =>
  call(PIN_HIGHLIGHT_TOOL, { title: "Mockup", note: "Look.", ...input }, status, turnId)

const found = (path: string) => ({ path, found: true })

describe("highlightsOf", () => {
  it("lists the documents each harness created, newest first under the Turn that last wrote them, without code, edits, failed writes or deleted files", () => {
    const placed = new Map([
      ["/work/app/docs/plan.md", found("docs/plan.md")],
      ["./chart.svg", found("chart.svg")],
      ["src/greet.ts", found("src/greet.ts")],
      ["gone.md", { path: "gone.md", found: false }],
      ["/work/app/a.html", found("a.html")],
      ["docs/plan.md", found("docs/plan.md")],
    ])

    const { files } = highlightsOf(
      [
        call("Write", { file_path: "/work/app/docs/plan.md", content: "" }),
        call("write", { path: "./chart.svg", content: "" }),
        call("write", { path: "src/greet.ts", content: "" }),
        call("write", { path: "failed.md", content: "" }, "failed"),
        call("write", { path: "gone.md", content: "" }),
        call("apply_patch", { path: "a.html, README.md", added: ["/work/app/a.html"] }),
        call("Write", { file_path: "docs/plan.md", content: "" }, "done", "turn-2"),
      ],
      placed,
    )

    assert.deepStrictEqual(files, [
      { path: "docs/plan.md", turnId: "turn-2" },
      { path: "a.html", turnId: "turn-1" },
      { path: "chart.svg", turnId: "turn-1" },
    ])
  })

  it("keeps the latest pin of a file or page on top under the Turn that last made it, and leaves pinned files out of the written ones", () => {
    const placed = new Map([
      ["C:\\work\\app\\mock.html", found("mock.html")],
      ["mock.html", found("mock.html")],
      ["c:\\work\\app\\mock.html", found("mock.html")],
    ])

    const { pinned, files } = highlightsOf(
      [
        call("Write", { file_path: "C:\\work\\app\\mock.html", content: "" }),
        pin({ target: "mock.html", note: "First." }),
        pin({ target: "http://localhost:4321" }),
        pin({ target: "https://example.com" }, "failed"),
        pin({ target: "c:\\work\\app\\mock.html", note: "Second." }),
        pin({ target: "http://localhost:4321/", note: "Again." }, undefined, "turn-2"),
        call("Write", { file_path: "mock.html", content: "" }, "done", "turn-3"),
      ],
      placed,
    )

    assert.deepStrictEqual(pinned, [
      { title: "Mockup", note: "Again.", target: "http://localhost:4321/", turnId: "turn-2" },
      { title: "Mockup", note: "Second.", target: "mock.html", turnId: "turn-3" },
    ])
    assert.deepStrictEqual(files, [])
  })

  it("drops an unpinned file or page, listing a document it wrote again, until it is pinned anew", () => {
    const unpin = (input: Readonly<Record<string, string>>) => call(UNPIN_HIGHLIGHT_TOOL, input)

    const placed = new Map([
      ["plan.md", found("plan.md")],
      ["/work/app/plan.md", found("plan.md")],
    ])

    const calls = [
      call("write", { path: "plan.md", content: "" }),
      pin({ target: "plan.md" }),
      pin({ target: "http://localhost:4321/" }),
      unpin({ target: "/work/app/plan.md" }),
      unpin({ target: "http://localhost:4321" }),
    ]

    assert.deepStrictEqual(highlightsOf(calls, placed), {
      pinned: [],
      files: [{ path: "plan.md", turnId: "turn-1" }],
    })

    assert.deepStrictEqual(highlightsOf([...calls, pin({ target: "plan.md" })], placed), {
      pinned: [{ title: "Mockup", note: "Look.", target: "plan.md", turnId: "turn-1" }],
      files: [],
    })
  })
})

describe("filesNamedIn", () => {
  it("asks the host about pins and documents only, newest first, within its limit", () => {
    const calls = [
      pin({ target: "old.md" }),
      call("write", { path: "src/greet.ts", content: "" }),
      ...Array.from({ length: 600 }, (_, n) =>
        call("write", { path: `notes-${n}.md`, content: "" }),
      ),
    ]

    const named = filesNamedIn(calls, ["notes-599.md"])

    assert.lengthOf(named, 500)
    assert.deepStrictEqual(named.slice(0, 2), ["notes-599.md", "notes-598.md"])
    assert.notInclude(named, "src/greet.ts")
  })
})

describe("pin_highlight and unpin_highlight", () => {
  it.live(
    "pins a file, even once deleted, until it is unpinned, refusing what it can't pin or unpin",
    () =>
      Effect.gen(function* () {
        const f = yield* threadsFixture
        const thread = yield* f.start()
        yield* f.transcript(thread.id, settled(1))
        const file = join(f.worktree(thread.id), "plan.md")
        yield* Effect.promise(() => writeFile(file, "# Plan"))

        const calling = callsFrom(f, thread.id)

        const pinning = (input: Readonly<Record<string, string>>) =>
          calling(glassCall(PIN_HIGHLIGHT_TOOL, { title: "Plan", note: "Read.", ...input }))

        const unpinning = (target: Readonly<Record<string, string>>) =>
          calling(glassCall(UNPIN_HIGHLIGHT_TOOL, target))

        const highlights = (arrived: (highlights: Highlights) => boolean) =>
          until(f.client.WatchHighlights({ threadId: thread.id }), arrived)

        const missing = yield* pinning({ target: "missing.md" })
        assert.equal(missing.status, "failed")
        assert.include(missing.text, "missing.md isn't a file in your Thread's folder")

        const script = yield* pinning({ target: "javascript:alert(1)" })
        assert.include(script.text, "a full http or https address")

        assert.equal((yield* pinning({ target: file })).status, "done")
        yield* Effect.promise(() => rm(file))

        const { pinned } = yield* highlights((listed) => listed.pinned.length > 0)
        assert.deepStrictEqual(
          pinned.map(({ title, note, target }) => ({ title, note, target })),
          [{ title: "Plan", note: "Read.", target: "plan.md" }],
        )

        const unknown = yield* unpinning({ target: "https://example.com" })
        assert.include(unknown.text, "isn't pinned. Your Thread's pins: plan.md.")

        assert.equal((yield* unpinning({ target: "plan.md" })).status, "done")
        yield* highlights((listed) => listed.pinned.length === 0)
      }),
  )
})
