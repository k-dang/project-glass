import { assert, it } from "@effect/vitest"
import { THREAD_FILES_PATH, ThreadError, TOKEN_PARAM } from "@glass/contracts"
import { Effect } from "effect"
import { mkdir, realpath, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { MAX_PART_BYTES } from "./agentHost/FolderFiles"
import { LAUNCH_TOKEN } from "../test/harness"
import { settled, threadsFixture } from "../test/threadsFixture"

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
)

const real = (path: string) => Effect.promise(() => realpath(path))

it.live(
  "serves the files in a Thread's folder by path, typed for a browser, only to Browser panes of the place it runs in and nothing outside it",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const local = yield* f.start()
      const sandboxed = yield* f.startSandbox()
      yield* f.transcript(local.id, settled(1))
      yield* f.transcript(sandboxed.id, settled(1))
      const worktree = f.worktree(local.id)

      yield* Effect.promise(async () => {
        await mkdir(join(worktree, "docs", "my plan"), { recursive: true })
        await writeFile(join(worktree, "docs", "my plan", "index.html"), "<h1>Plan</h1>")
        await writeFile(join(worktree, "docs", "my plan", "style.css"), "h1 { color: red }")
        await writeFile(join(worktree, "docs", "my plan", "shot.png"), png)
      })

      const get = (place: string, threadId: string, path: string) =>
        Effect.promise(async () => {
          const response = await fetch(
            `${f.baseUrl}${THREAD_FILES_PATH}/${place}/${threadId}/${path}?${TOKEN_PARAM}=${LAUNCH_TOKEN}`,
          )

          return {
            status: response.status,
            type: response.headers.get("content-type"),
            body: Buffer.from(await response.arrayBuffer()),
          }
        })

      const page = yield* get("local", local.id, "docs/my%20plan/index.html")
      assert.deepStrictEqual(
        { ...page, body: page.body.toString() },
        { status: 200, type: "text/html; charset=utf-8", body: "<h1>Plan</h1>" },
      )

      const style = yield* get("local", local.id, "docs/my%20plan/style.css")
      assert.equal(style.type, "text/css; charset=utf-8")

      const image = yield* get("local", local.id, "docs/my%20plan/shot.png")
      assert.deepStrictEqual(image, { status: 200, type: "image/png", body: png })

      assert.equal((yield* get("local", local.id, "..%2F..%2Fsecrets.txt")).status, 404)
      assert.equal((yield* get("local", local.id, "docs/missing.html")).status, 404)

      assert.deepStrictEqual(
        [
          (yield* get("local", local.id, "README.md")).status,
          (yield* get("sandbox", local.id, "README.md")).status,
          (yield* get("sandbox", sandboxed.id, "README.md")).status,
          (yield* get("local", sandboxed.id, "README.md")).status,
        ],
        [200, 404, 200, 404],
      )
    }),
)

it.live(
  "serves a video in a Thread's folder in the parts a player asks for, on this device or in a Sandbox",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const local = yield* f.start()
      const sandboxed = yield* f.startSandbox()
      yield* f.transcript(local.id, settled(1))
      yield* f.transcript(sandboxed.id, settled(1))
      const video = Buffer.alloc(MAX_PART_BYTES + 10, "glass")

      yield* Effect.promise(async () => {
        await writeFile(join(f.worktree(local.id), "demo.mp4"), video)
        await writeFile(join(f.sandboxes.checkout(sandboxed.id), "demo.webm"), video)
      })

      const get = (place: string, threadId: string, path: string, range: string) =>
        Effect.promise(async () => {
          const response = await fetch(
            `${f.baseUrl}${THREAD_FILES_PATH}/${place}/${threadId}/${path}?${TOKEN_PARAM}=${LAUNCH_TOKEN}`,
            { headers: { range } },
          )

          return {
            status: response.status,
            type: response.headers.get("content-type"),
            range: response.headers.get("content-range"),
            body: Buffer.from(await response.arrayBuffer()),
          }
        })

      assert.deepStrictEqual(yield* get("local", local.id, "demo.mp4", "bytes=0-"), {
        status: 206,
        type: "video/mp4",
        range: `bytes 0-${MAX_PART_BYTES - 1}/${video.length}`,
        body: video.subarray(0, MAX_PART_BYTES),
      })
      assert.deepStrictEqual(yield* get("local", local.id, "demo.mp4", "bytes=5-9"), {
        status: 206,
        type: "video/mp4",
        range: `bytes 5-9/${video.length}`,
        body: video.subarray(5, 10),
      })
      assert.deepStrictEqual(
        yield* get("sandbox", sandboxed.id, "demo.webm", `bytes=${MAX_PART_BYTES}-`),
        {
          status: 206,
          type: "video/webm",
          range: `bytes ${MAX_PART_BYTES}-${video.length - 1}/${video.length}`,
          body: video.subarray(MAX_PART_BYTES),
        },
      )

      const past = yield* get("local", local.id, "demo.mp4", `bytes=${video.length}-`)
      assert.deepStrictEqual([past.status, past.range], [416, `bytes */${video.length}`])
      assert.equal((yield* get("local", local.id, "..%2F..%2Fsecrets.mp4", "bytes=0-")).status, 404)
    }),
)

it.live(
  "locates a local Thread's file on this device, but nothing outside its folder or in a Sandbox",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const local = yield* f.start()
      const sandboxed = yield* f.startSandbox()
      const readme = join(f.worktree(local.id), "README.md")

      const locate = (threadId: string, path: string) =>
        f.client.LocateThreadFile({ threadId, path })

      assert.equal(yield* real(yield* locate(local.id, "README.md")), yield* real(readme))
      assert.instanceOf(yield* Effect.flip(locate(local.id, "../../secrets.txt")), ThreadError)
      assert.instanceOf(yield* Effect.flip(locate(sandboxed.id, "README.md")), ThreadError)
    }),
)
