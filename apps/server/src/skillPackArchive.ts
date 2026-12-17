import { Effect } from "effect"
import { createHash } from "node:crypto"
import { Parser } from "tar"

export interface ArchiveFile {
  readonly path: string
  readonly sha: string
  readonly executable: boolean
  readonly contents: Uint8Array
}

export const gitBlobSha = (contents: Uint8Array) =>
  createHash("sha1").update(`blob ${contents.length}\0`).update(contents).digest("hex")

const within = (folder: string, path: string) => {
  if (folder === "") return path

  if (path === folder) return ""

  return path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : null
}

export const filesInArchive = (archive: Uint8Array, folder: string) =>
  Effect.callback<ReadonlyArray<ArchiveFile> | null, Error>((resume) => {
    const files: Array<ArchiveFile> = []
    let root: string | undefined
    let found = folder === ""

    const parser = new Parser({
      strict: true,
      onReadEntry: (entry) => {
        const raw = (entry.header.path ?? "").replace(/\/$/, "")
        const parts = raw.split("/")
        const prefix = parts[0]
        root ??= prefix

        if (
          !prefix ||
          prefix !== root ||
          (parts.length === 1 && entry.type !== "Directory") ||
          raw.includes("\\") ||
          parts.some((part) => part === "" || part === "." || part === "..")
        ) {
          return parser.abort(new Error("Expected one repository folder in the archive."))
        }

        const path = within(folder, raw.slice(prefix.length + 1))

        if (path !== null) found = true

        if (path === null || path === "" || entry.type !== "File") return entry.resume()

        const chunks: Array<Buffer> = []

        entry.on("data", (chunk: Buffer) => chunks.push(chunk))
        entry.on("end", () => {
          const contents = Buffer.concat(chunks)

          files.push({
            path,
            sha: gitBlobSha(contents),
            executable: ((entry.mode ?? 0) & 0o100) !== 0,
            contents,
          })
        })
      },
    })

    parser.on("error", (error: Error) => resume(Effect.fail(error)))
    parser.on("end", () => resume(Effect.succeed(found ? files : null)))
    parser.end(Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength))
  })
