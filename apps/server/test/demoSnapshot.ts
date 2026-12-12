import { Effect, Predicate, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { createHash } from "node:crypto"
import {
  closeSync,
  cpSync,
  ftruncateSync,
  openSync,
  writeSync,
  existsSync,
  globSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { hostRecordPath } from "../src/agentHost/hostAddress.ts"

const SNAPSHOTS = join(tmpdir(), "glass-demo-snapshots")

const DATA = "data"

const ABOUT = "snapshot.json"

const NOT_KEPT = new Set(["backend.log", "prepare.log", "demo-ready", "demo-prepared"])

const About = Schema.Struct({ dataDirectory: Schema.String, takenAt: Schema.Number })

type About = typeof About.Type

const decodeAbout = Schema.decodeUnknownSync(Schema.fromJsonString(About))

type Cell = string | number | bigint | Uint8Array | null

const filesUnder = (path: string): ReadonlyArray<string> =>
  statSync(path).isDirectory()
    ? readdirSync(path, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .toSorted()
    : [path]

export const demoSnapshotKey = (
  inputs: ReadonlyArray<string>,
  settings: Readonly<Record<string, string | undefined>>,
) => {
  const hash = createHash("sha256").update(JSON.stringify(settings))

  for (const input of inputs)
    for (const file of filesUnder(input)) hash.update(`\0${file}\0`).update(readFileSync(file))

  return hash.digest("base64url").slice(0, 24)
}

export const hasDemoSnapshot = (key: string) => existsSync(join(SNAPSHOTS, key, ABOUT))

export const saveDemoSnapshot = (key: string, dataDirectory: string) => {
  const partial = join(SNAPSHOTS, `${key}.${process.pid}.partial`)
  const record = basename(hostRecordPath(dataDirectory))

  cpSync(dataDirectory, join(partial, DATA), {
    recursive: true,
    filter: (source) => {
      const name = basename(source)

      return !NOT_KEPT.has(name) && name !== record
    },
  })

  const about: About = { dataDirectory, takenAt: Date.now() }
  writeFileSync(join(partial, ABOUT), JSON.stringify(about))

  for (const old of readdirSync(SNAPSHOTS))
    if (old !== basename(partial)) rmSync(join(SNAPSHOTS, old), { recursive: true, force: true })

  renameSync(partial, join(SNAPSHOTS, key))
}

export interface Moved {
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
  const text = readFileSync(file, "utf8")
  const next = relocated(moved, text)

  if (next === text) return

  // WARNING: Git marks a worktree's .git file hidden, and Windows refuses to open a hidden file for a fresh write, so this writes over it in place.
  const handle = openSync(file, "r+")

  try {
    writeSync(handle, next, 0)
    ftruncateSync(handle, Buffer.byteLength(next))
  } finally {
    closeSync(handle)
  }
}

const sessionFolderOf = (path: string) => path.replaceAll(/[\\/:]/g, "-")

// WARNING: Git worktrees and pi's sessions name their folders by absolute path, so a restored home rewrites them before git or pi reads them.
export const restoreDemoSnapshot = (key: string, dataDirectory: string): Moved => {
  const snapshot = join(SNAPSHOTS, key)
  const about = decodeAbout(readFileSync(join(snapshot, ABOUT), "utf8"))

  cpSync(join(snapshot, DATA), dataDirectory, { recursive: true })

  const moved: Moved = {
    from: about.dataDirectory,
    to: dataDirectory,
    by: Date.now() - about.takenAt,
  }

  const sessions = globSync("demo/pi/**/sessions/*", { cwd: dataDirectory })
  const [fromFolder, toFolder] = [sessionFolderOf(moved.from), sessionFolderOf(moved.to)]

  for (const session of sessions)
    if (session.includes(fromFolder))
      renameSync(
        join(dataDirectory, session),
        join(dataDirectory, session.replace(fromFolder, toFolder)),
      )

  for (const file of globSync(
    [
      "worktrees/**/.git",
      "demo/repositories/*/.git/config",
      "demo/repositories/*/.git/worktrees/*/gitdir",
      "demo/pi/**/sessions/**/*.jsonl",
    ],
    { cwd: dataDirectory },
  ))
    if (statSync(join(dataDirectory, file)).isFile()) relocateFile(moved, join(dataDirectory, file))

  return moved
}

export const relocateDemoDatabase = Effect.fnUntraced(function* (moved: Moved) {
  const sql = yield* SqlClient.SqlClient

  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL%'
      AND sql NOT LIKE '%WITHOUT ROWID%'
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
