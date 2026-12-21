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
import { highlightsOf } from "./Highlights"

const call = (name: string, input: Schema.JsonObject, status: "done" | "failed" = "done") =>
  ToolCallPart.make({
    toolCallId: name,
    name,
    inputSummary: "",
    input: JSON.stringify(input),
    output: "",
    status,
    parentToolCallId: null,
  })

const pin = (input: Readonly<Record<string, string>>, status?: "failed") =>
  call(PIN_HIGHLIGHT_TOOL, { title: "Mockup", note: "Look.", ...input }, status)

describe("highlightsOf", () => {
  it("lists the documents each harness created, newest first, without code, edits or failed writes", () => {
    const { files } = highlightsOf("/work/app", [
      call("Write", { file_path: "/work/app/docs/plan.md", content: "" }),
      call("write", { path: "./chart.svg", content: "" }),
      call("write", { path: "src/greet.ts", content: "" }),
      call("write", { path: "failed.md", content: "" }, "failed"),
      call("apply_patch", { path: "a.html, README.md", added: ["/work/app/a.html"] }),
      call("Write", { file_path: "docs/plan.md", content: "" }),
    ])

    assert.deepStrictEqual(files, ["docs/plan.md", "a.html", "chart.svg"])
  })

  it("keeps the latest pin of a file or page on top, and leaves pinned files out of the written ones", () => {
    const { pinned, files } = highlightsOf("C:\\work\\app", [
      call("Write", { file_path: "C:\\work\\app\\mock.html", content: "" }),
      pin({ target: "mock.html", note: "First." }),
      pin({ target: "http://localhost:4321" }),
      pin({ target: "https://example.com" }, "failed"),
      pin({ target: "c:\\work\\app\\mock.html", note: "Second." }),
      pin({ target: "http://localhost:4321/", note: "Again." }),
    ])

    assert.deepStrictEqual(pinned, [
      { title: "Mockup", note: "Again.", target: "http://localhost:4321/" },
      { title: "Mockup", note: "Second.", target: "mock.html" },
    ])
    assert.deepStrictEqual(files, [])
  })

  it("drops an unpinned file or page, listing a document it wrote again, until it is pinned anew", () => {
    const unpin = (input: Readonly<Record<string, string>>) => call(UNPIN_HIGHLIGHT_TOOL, input)

    const calls = [
      call("write", { path: "plan.md", content: "" }),
      pin({ target: "plan.md" }),
      pin({ target: "http://localhost:4321/" }),
      unpin({ target: "/work/app/plan.md" }),
      unpin({ target: "http://localhost:4321" }),
    ]

    assert.deepStrictEqual(highlightsOf("/work/app", calls), { pinned: [], files: ["plan.md"] })

    assert.deepStrictEqual(highlightsOf("/work/app", [...calls, pin({ target: "plan.md" })]), {
      pinned: [{ title: "Mockup", note: "Look.", target: "plan.md" }],
      files: [],
    })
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
        assert.deepStrictEqual(pinned, [{ title: "Plan", note: "Read.", target: "plan.md" }])

        const unknown = yield* unpinning({ target: "https://example.com" })
        assert.include(unknown.text, "isn't pinned. Your Thread's pins: plan.md.")

        assert.equal((yield* unpinning({ target: "plan.md" })).status, "done")
        yield* highlights((listed) => listed.pinned.length === 0)
      }),
  )
})
