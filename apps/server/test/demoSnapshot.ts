import { Effect, type Layer, Predicate, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { createHash, randomUUID } from "node:crypto"
import {
  closeSync,
  cpSync,
  ftruncateSync,
  openSync,
  writeSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { copyFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, matchesGlob, relative } from "node:path"
import { hostRecordPath } from "../src/agentHost/hostAddress.ts"
import type { FakeScale } from "./demoScale.ts"
import { bundledPiProgram } from "./demoThread"
import { pinnedClaudeProgram } from "./pinnedClaude"

const SNAPSHOTS = join(process.env["GLASS_DEMO_TEMP_ROOT"] ?? tmpdir(), "glass-demo-snapshots")

const DATA = "data"

const ABOUT = "snapshot.json"

const KEPT_UNUSED_FOR = 7 * 24 * 60 * 60 * 1000

const NOT_KEPT = new Set(["backend.log", "mcp-oauth.key"])

// WARNING: The agent host exits once the seeding backend leaves, and deletes each session's scratch folder beside its worktree while this copies, so those folders stay out.
const SESSION_SCRATCH = /.\.(?:pi|skills-[\da-f-]+)$/

const About = Schema.Struct({ dataDirectory: Schema.String, takenAt: Schema.Number })

type About = typeof About.Type

const decodeAbout = Schema.decodeUnknownSync(Schema.fromJsonString(About))

type Cell = string | number | bigint | Uint8Array | null

const filesUnder = (
  path: string,
): ReadonlyArray<{ readonly name: string; readonly file: string }> =>
  statSync(path).isDirectory()
    ? readdirSync(path, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .toSorted()
        .map((file) => ({ name: relative(path, file), file }))
    : [{ name: basename(path), file: path }]

export const demoSnapshotKey = (inputs: ReadonlyArray<string>, scale: FakeScale) => {
  const hash = createHash("sha256")
    .update(JSON.stringify(scale))
    .update(pinnedClaudeProgram())
    .update(bundledPiProgram())

  for (const input of inputs)
    for (const { name, file } of filesUnder(input))
      hash.update(`\0${name}\0`).update(readFileSync(file))

  return hash.digest("base64url").slice(0, 24)
}

export const hasDemoSnapshot = (key: string) => existsSync(join(SNAPSHOTS, key, ABOUT))

export const saveDemoSnapshot = Effect.fnUntraced(function* (key: string, dataDirectory: string) {
  const partial = join(SNAPSHOTS, `${key}.${randomUUID()}.partial`)
  const record = basename(hostRecordPath(dataDirectory))

  // WARNING: Claude removes its process keys on exit. Resumable transcripts live under projects.
  const processKeys = join(dataDirectory, "demo", "claude", ".claude", "sessions")

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => rmSync(partial, { recursive: true, force: true })),
  )

  yield* copySnapshot(
    dataDirectory,
    join(partial, DATA),
    (source, name) =>
      source !== processKeys &&
      !NOT_KEPT.has(name) &&
      name !== record &&
      !SESSION_SCRATCH.test(name),
  )

  const about: About = { dataDirectory, takenAt: Date.now() }
  writeFileSync(join(partial, ABOUT), JSON.stringify(about))

  // WARNING: Concurrent launches may publish the same snapshot. Keep the first complete copy.
  try {
    renameSync(partial, join(SNAPSHOTS, key))
  } catch (error) {
    if (!hasDemoSnapshot(key)) throw error
  }

  removeUnusedSnapshots()
}, Effect.scoped)

const removeUnusedSnapshots = () => {
  const before = Date.now() - KEPT_UNUSED_FOR

  for (const name of readdirSync(SNAPSHOTS)) {
    const folder = join(SNAPSHOTS, name)
    const used = existsSync(join(folder, ABOUT)) ? join(folder, ABOUT) : folder

    const stat = statSync(used, { throwIfNoEntry: false })

    if (stat && stat.mtimeMs < before) rmSync(folder, { recursive: true, force: true })
  }
}

interface Moved {
  readonly from: string
  readonly to: string
  readonly by: number
}

const pathForms = (path: string) => [
  path.replaceAll("\\", "\\\\"),
  path,
  path.replaceAll("\\", "/"),
]

const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g

const relocated = ({ from, to, by }: Moved, text: string) => {
  const to_ = pathForms(to)

  const moved = pathForms(from).reduce(
    (current, form, index) => current.replaceAll(form, to_[index]!),
    text,
  )

  return moved.replace(ISO_TIME, (time) => new Date(Date.parse(time) + by).toISOString())
}

const relocateFile = (moved: Moved, file: string) => {
  // WARNING: Git marks worktree .git files hidden. Windows permits updating them in place.
  const handle = openSync(file, "r+")

  try {
    const text = readFileSync(handle, "utf8")
    const next = relocated(moved, text)

    if (next === text) return

    writeSync(handle, next, 0)
    ftruncateSync(handle, Buffer.byteLength(next))
  } finally {
    closeSync(handle)
  }
}

const sessionFolders = [
  {
    glob: "demo/pi/.pi/agent/sessions/*",
    encode: (path: string) => path.replaceAll(/[\\/:]/g, "-"),
  },
  {
    glob: "demo/claude/.claude/projects/*",
    encode: (path: string) => path.replaceAll(/[^a-zA-Z0-9]/g, "-"),
  },
]

// WARNING: Every text cell gets the same rewrite as the files, Turn content included, so times and paths a transcript quotes move with the demo it describes.
const relocateDatabase = Effect.fnUntraced(function* (moved: Moved) {
  const sql = yield* SqlClient.SqlClient

  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
  `

  yield* sql.withTransaction(
    Effect.forEach(
      tables,
      Effect.fnUntraced(function* ({ name }) {
        const rows = yield* sql.unsafe<Record<string, Cell>>(
          `SELECT rowid AS glass_rowid, * FROM "${name}"`,
        )

        yield* Effect.forEach(
          rows,
          ({ glass_rowid, ...row }) => {
            const changed = Object.entries(row).flatMap(([column, value]) => {
              if (!Predicate.isString(value)) return []

              const next = relocated(moved, value)

              return next === value ? [] : [[column, next] as const]
            })

            return changed.length === 0
              ? Effect.void
              : sql
                  .unsafe(
                    `UPDATE "${name}" SET ${changed.map(([column]) => `"${column}" = ?`).join(", ")} WHERE rowid = ?`,
                    [...changed.map(([, next]) => next), glass_rowid],
                  )
                  .pipe(Effect.asVoid)
          },
          { discard: true },
        )
      }),
      { discard: true },
    ),
  )
})

const relocatedFiles = [
  "worktrees/**/.git",
  "demo/repositories/*/.git/config",
  "demo/repositories/*/.git/worktrees/*/gitdir",
  "demo/pi/.pi/agent/sessions/**/*.jsonl",
  "demo/claude/.claude/projects/**/*.jsonl",
]

const copySnapshot = Effect.fnUntraced(function* (
  source: string,
  destination: string,
  keep?: (path: string, name: string) => boolean,
) {
  const files: string[] = []
  const folders: string[] = []
  mkdirSync(destination, { recursive: true, mode: 0o700 })

  const visit = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)

      if (keep && !keep(path, entry.name)) continue

      const name = relative(source, path)

      if (entry.isDirectory()) {
        mkdirSync(join(destination, name), { recursive: true, mode: 0o700 })
        folders.push(name)
        visit(path)
      } else if (entry.isFile()) files.push(name)
      else cpSync(path, join(destination, name))
    }
  }

  visit(source)

  yield* Effect.forEach(
    files,
    (name) =>
      Effect.promise(() => copyFile(join(source, name), join(destination, name))).pipe(
        Effect.uninterruptible,
      ),
    { concurrency: 8, discard: true },
  )

  return { files, folders }
})

// WARNING: Git worktrees and CLI sessions name their folders by absolute path, so a restored home rewrites them before git or pi reads them.
export const restoreDemoSnapshot = Effect.fnUntraced(function* (
  key: string,
  dataDirectory: string,
  database: Layer.Layer<SqlClient.SqlClient, unknown>,
) {
  const snapshot = join(SNAPSHOTS, key)
  const about = decodeAbout(readFileSync(join(snapshot, ABOUT), "utf8"))
  const now = new Date()
  utimesSync(join(snapshot, ABOUT), now, now)

  const { files, folders } = yield* copySnapshot(join(snapshot, DATA), dataDirectory)

  const moved: Moved = {
    from: about.dataDirectory,
    to: dataDirectory,
    by: Date.now() - about.takenAt,
  }

  for (const file of files)
    if (relocatedFiles.some((glob) => matchesGlob(file, glob)))
      relocateFile(moved, join(dataDirectory, file))

  for (const { glob, encode } of sessionFolders) {
    const from = encode(moved.from)
    const to = encode(moved.to)

    for (const session of folders)
      if (session.includes(from) && matchesGlob(session, glob))
        renameSync(join(dataDirectory, session), join(dataDirectory, session.replace(from, to)))
  }

  yield* relocateDatabase(moved).pipe(Effect.provide(database))
})
