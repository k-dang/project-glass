import { assert, it } from "@effect/vitest"
import { ToDo, ToDoImage, type ToDoImageUpload } from "@glass/contracts"
import { ConfigProvider, Context, DateTime, Effect, type FileSystem, Layer, Stream } from "effect"
import { existsSync } from "node:fs"
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { isolatedHome, LAUNCH_TOKEN, restartableBackend } from "../test/harness"
import { wrappedFileSystem } from "../test/wrappedFileSystem"
import { ActivityLog } from "./ActivityLog"
import { DatabaseLive } from "./Database"
import { ServerConfig } from "./ServerConfig"
import { ToDos } from "./ToDos"

const toDo = (id: number, title: string, done = false, notes = "") =>
  new ToDo({ id, title, notes, done })

it.live("keeps open to-dos in the order added, above done ones, across restarts", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome

    const { client, restart } = yield* restartableBackend({}, home)
    assert.deepStrictEqual(yield* client.ListToDos(), [])

    yield* client.AddToDo({ title: "Write the release notes", notes: "" })
    yield* client.AddToDo({ title: "Follow up on #42", notes: "" })
    assert.deepStrictEqual(
      yield* client.AddToDo({ title: "Rebase the branch", notes: "Onto main" }),
      { id: 3, savedImages: 0 },
    )
    assert.deepStrictEqual(yield* client.ListToDos(), [
      toDo(1, "Write the release notes"),
      toDo(2, "Follow up on #42"),
      toDo(3, "Rebase the branch", false, "Onto main"),
    ])
    yield* client.AddToDo({ title: "Ship the flag", notes: "Mention the flag" })

    yield* client.SetToDoDone({ id: 1, done: true })
    assert.deepStrictEqual(yield* client.ListToDos(), [
      toDo(2, "Follow up on #42"),
      toDo(3, "Rebase the branch", false, "Onto main"),
      toDo(4, "Ship the flag", false, "Mention the flag"),
      toDo(1, "Write the release notes", true),
    ])

    yield* client.EditToDo({ id: 2, title: "Follow up on #43", notes: "After CI\npasses" })
    yield* client.DeleteToDo({ id: 3 })

    const restarted = (yield* restart).client
    assert.deepStrictEqual(yield* restarted.ListToDos(), [
      toDo(2, "Follow up on #43", false, "After CI\npasses"),
      toDo(4, "Ship the flag", false, "Mention the flag"),
      toDo(1, "Write the release notes", true),
    ])
    yield* restarted.SetToDoDone({ id: 1, done: false })
    assert.deepStrictEqual(yield* restarted.ListToDos(), [
      toDo(1, "Write the release notes"),
      toDo(2, "Follow up on #43", false, "After CI\npasses"),
      toDo(4, "Ship the flag", false, "Mention the flag"),
    ])
  }),
)

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

const shot = (thumbnail: string): ToDoImageUpload => ({
  mediaType: "image/png",
  data: png,
  thumbnail,
})

const imageDir = (home: string) => join(home, ".project-glass", "to-do-images")

const filesIn = (home: string) =>
  Effect.promise(async () => (existsSync(imageDir(home)) ? await readdir(imageDir(home)) : []))

const imageRows = (home: string) =>
  Effect.sync(() => {
    const db = new DatabaseSync(join(home, ".project-glass", "glass.db"), { readOnly: true })

    try {
      return db
        .prepare("SELECT id, to_do_id, file_name, media_type FROM to_do_image ORDER BY id")
        .all()
        .map((row) => ({
          id: Number(row.id),
          to_do_id: Number(row.to_do_id),
          file_name: String(row.file_name),
          media_type: String(row.media_type),
        }))
    } finally {
      db.close()
    }
  })

it.live("keeps pasted images with a to-do until they are removed or the to-do is deleted", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const first = shot("AQIDBA==")
    const second = shot("BAUGBw==")
    const third = shot("CAkKCw==")

    const { client, quit, restart } = yield* restartableBackend({}, home)

    const added = yield* client.AddToDo({
      title: "Screenshot the dialog",
      notes: "Red button",
      images: [first, second],
    })

    assert.deepStrictEqual(added, { id: 1, savedImages: 2 })
    assert.deepStrictEqual(yield* client.ListToDos(), [
      new ToDo({
        id: 1,
        title: "Screenshot the dialog",
        notes: "Red button",
        done: false,
        images: [
          new ToDoImage({ id: 1, mediaType: "image/png" }),
          new ToDoImage({ id: 2, mediaType: "image/png" }),
        ],
      }),
    ])
    assert.deepStrictEqual(yield* client.ReadToDoImage({ id: 1, size: "full" }), {
      mediaType: "image/png",
      data: png,
    })
    assert.deepStrictEqual(yield* client.ReadToDoImage({ id: 2, size: "thumbnail" }), {
      mediaType: "image/png",
      data: second.thumbnail,
    })

    const plain = yield* client.AddToDo({ title: "No picture", notes: "" })
    assert.deepStrictEqual(plain, { id: 2, savedImages: 0 })

    const attached = yield* client.AttachToDoImages({ id: 1, images: [third] })
    assert.deepStrictEqual(
      (yield* client.ListToDos())[0]?.images.map(({ id }) => id),
      [1, 2, 3],
    )

    assert.deepStrictEqual(attached, { id: 1, savedImages: 1 })
    const removedFile = (yield* imageRows(home)).find((row) => row.id === 2)?.file_name
    yield* client.RemoveToDoImage({ id: 2 })
    assert.deepStrictEqual(
      (yield* client.ListToDos())[0]?.images.map(({ id }) => id),
      [1, 3],
    )
    assert.equal(removedFile === undefined, false)
    assert.deepStrictEqual(
      (yield* filesIn(home)).filter((name) => name.startsWith(removedFile ?? "")),
      [],
    )
    yield* quit

    yield* Effect.promise(() => writeFile(join(imageDir(home), "leftover"), "stale"))

    const relaunched = (yield* restart).client
    assert.equal((yield* filesIn(home)).includes("leftover"), false)
    assert.deepStrictEqual(
      (yield* relaunched.ListToDos())[0]?.images.map(({ id }) => id),
      [1, 3],
    )
    assert.deepStrictEqual(yield* relaunched.ReadToDoImage({ id: 3, size: "full" }), {
      mediaType: "image/png",
      data: png,
    })

    yield* relaunched.DeleteToDo({ id: 1 })
    assert.deepStrictEqual(yield* relaunched.ListToDos(), [toDo(2, "No picture")])
    yield* quit

    assert.deepStrictEqual(yield* filesIn(home), [])
    assert.deepStrictEqual(yield* imageRows(home), [])
  }),
)

it.live("retries only the unsaved suffix on the inserted to-do", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const { client } = yield* restartableBackend({}, home)
    const fields = { title: "Same title", notes: "" }
    yield* client.AddToDo(fields)

    const added = yield* client.AddToDo({
      ...fields,
      images: [shot("AQID"), shot("@@@"), shot("BAUG")],
    })

    assert.deepStrictEqual(added, { id: 2, savedImages: 1 })
    assert.deepStrictEqual(
      yield* client.AttachToDoImages({ id: added.id, images: [shot("AwIB"), shot("BAUG")] }),
      { id: 2, savedImages: 2 },
    )
    assert.deepStrictEqual(
      (yield* client.ListToDos()).map((item) => item.images.length),
      [0, 3],
    )
    assert.equal((yield* filesIn(home)).length, 6)
  }),
)

it.live("keeps the to-do when its image directory is blocked", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const directory = join(home, ".project-glass")

    yield* Effect.promise(() => mkdir(directory, { recursive: true }))
    yield* Effect.promise(() => writeFile(join(directory, "to-do-images"), "not a directory"))

    const { client } = yield* restartableBackend({}, home)
    yield* client.AddToDo({ title: "Keep me", notes: "" })

    const blocked = yield* client.AddToDo({
      title: "Another shot",
      notes: "",
      images: [shot("AQIDBA==")],
    })

    assert.deepStrictEqual(blocked, { id: 2, savedImages: 0 })
    assert.deepStrictEqual(yield* client.ListToDos(), [toDo(1, "Keep me"), toDo(2, "Another shot")])
    assert.isTrue((yield* Effect.promise(() => stat(join(directory, "to-do-images")))).isFile())
    assert.deepStrictEqual(yield* imageRows(home), [])
  }),
)

it.live("still deletes a to-do when an image file cannot be removed", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome

    const { client } = yield* restartableBackend({}, home)
    yield* client.AddToDo({
      title: "Screenshot the dialog",
      notes: "",
      images: [shot("AQIDBA==")],
    })

    const stored = yield* imageRows(home)
    const fileName = stored[0]?.file_name

    if (fileName === undefined) throw new Error("missing image file")

    const blocked = join(imageDir(home), fileName)
    yield* Effect.promise(async () => {
      await rm(blocked)
      await mkdir(blocked)
      await writeFile(join(blocked, "kept"), "")
    })

    yield* client.DeleteToDo({ id: 1 })

    assert.deepStrictEqual(yield* client.ListToDos(), [])
    assert.deepStrictEqual(yield* imageRows(home), [])
    assert.equal((yield* filesIn(home)).includes(fileName), true)

    yield* client.AddToDo({
      title: "Next",
      notes: "",
      images: [{ ...shot("AQID"), data: "BQYH" }],
    })

    const created = (yield* client.ListToDos())[0]?.images[0]

    if (created === undefined) throw new Error("missing image")

    assert.deepStrictEqual(yield* client.ReadToDoImage({ id: created.id, size: "full" }), {
      mediaType: "image/png",
      data: "BQYH",
    })
  }),
)

const unused = Effect.die("Not used by to-dos")

const toDosIn = Effect.fnUntraced(function* (
  home: string,
  wrap: (fs: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>,
) {
  const services = yield* Layer.build(
    ToDos.layer.pipe(
      Layer.provide(
        Layer.succeed(
          ActivityLog,
          ActivityLog.of({
            record: () => Effect.void,
            changes: Stream.empty,
            touchedPullRequests: () => unused,
            lastLook: () => unused,
            list: () => unused,
            dailyCounts: () => unused,
          }),
        ),
      ),
      Layer.provide(DatabaseLive),
      Layer.provide(ServerConfig.layer),
      Layer.provide(wrappedFileSystem(wrap)),
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnvRecord({
            GLASS_PORT: "0",
            GLASS_TOKEN: LAUNCH_TOKEN,
            GLASS_HOME: home,
          }),
        ),
      ),
    ),
  )

  return Context.get(services, ToDos)
})

const mergedAt = (at: string) => [{ threadId: "merged", completedAt: DateTime.makeUnsafe(at) }]

it.live(
  "marks a merged Thread's to-dos done once, skipping ones the user finished first and merges from before the link",
  () =>
    Effect.gen(function* () {
      const toDos = yield* toDosIn(yield* isolatedHome, () => ({}))

      const merged = mergedAt("2100-01-01T00:00:00Z")

      yield* toDos.add("Fix spacing", "", [])
      yield* toDos.add("Rename the flag", "", [])
      yield* toDos.add("Tidy later", "", [])
      yield* toDos.linkThread("merged", [1, 2])
      yield* toDos.setDone(2, true)
      yield* toDos.setDone(2, false)

      yield* toDos.completeLinked(mergedAt("2000-01-01T00:00:00Z"))
      assert.isFalse((yield* toDos.list()).some(({ done }) => done))

      yield* toDos.completeLinked(merged)
      assert.deepStrictEqual(yield* toDos.list(), [
        toDo(2, "Rename the flag"),
        toDo(3, "Tidy later"),
        toDo(1, "Fix spacing", true),
      ])

      yield* toDos.setDone(1, false)
      yield* toDos.completeLinked(merged)
      assert.deepStrictEqual(yield* toDos.list(), [
        toDo(1, "Fix spacing"),
        toDo(2, "Rename the flag"),
        toDo(3, "Tidy later"),
      ])
    }),
)
