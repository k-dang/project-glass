import {
  BinaryFile,
  ChangedFile,
  type ChangeType,
  EmptyFile,
  type FilePatch,
  NoTextChanges,
  PatchTooLarge,
  TextPatch,
} from "@glass/contracts"
import { Array as Arr, Result } from "effect"

const MAX_PATCH_CHARS = 500_000

export const diffOptions = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--submodule=short",
  "--find-renames",
  "--raw",
  "--numstat",
  "--patch",
  "-z",
]

interface Summary {
  readonly status: string
  readonly path: string
  readonly previousPath: string | null
  readonly additions: number | null
  readonly deletions: number | null
}

const readSummary = (output: string): Result.Result<ReadonlyArray<Summary>, string> => {
  const fields = output.split("\0")
  const files: Array<Omit<Summary, "additions" | "deletions">> = []
  const counts: Array<Pick<Summary, "additions" | "deletions">> = []
  let next = 0

  while (next < fields.length) {
    const field = fields[next++]

    if (field === undefined || field === "") continue

    if (field.startsWith(":")) {
      const status = field.slice(field.lastIndexOf(" ") + 1)
      const renamed = status.startsWith("R")
      const first = fields[next++]
      const path = renamed ? fields[next++] : first

      if (first === undefined || path === undefined)
        return Result.fail("git's summary ends partway through a file")

      files.push({ status, previousPath: renamed ? first : null, path })
    } else {
      const [added = "", deleted = "", ...name] = field.split("\t")
      const file = files[counts.length]
      const path = name.join("\t")
      const previousPath = path === "" ? fields[next++] : null
      const currentPath = path === "" ? fields[next++] : path

      if (file === undefined || file.previousPath !== previousPath || file.path !== currentPath)
        return Result.fail("git's raw and numstat summaries name different files")

      counts.push({
        additions: added === "-" ? null : Number(added),
        deletions: deleted === "-" ? null : Number(deleted),
      })
    }
  }

  if (files.length !== counts.length)
    return Result.fail("git's raw and numstat summaries name different files")

  return Result.succeed(Arr.zipWith(files, counts, (file, count) => ({ ...file, ...count })))
}

const splitDiff = (output: string) => {
  const patchSeparator = "\0\0"
  const end = output.indexOf(patchSeparator)

  return end === -1
    ? { summary: output, patch: "" }
    : { summary: output.slice(0, end), patch: output.slice(end + patchSeparator.length) }
}

const changeType = (status: string): ChangeType => {
  if (status.startsWith("A")) return "added"

  if (status.startsWith("D")) return "deleted"

  return status.startsWith("R") ? "renamed" : "modified"
}

const filePatch = (summary: Summary, sections: ReadonlyArray<string>): FilePatch => {
  if (summary.additions === null) return BinaryFile.make({})

  const hunks = sections
    .flatMap((section) => {
      const start = section.search(/^@@ /m)

      return start === -1 ? [] : [section.slice(start)]
    })
    .join("")
    .replace(/\n$/, "")

  if (hunks === "")
    return summary.status === "A" || summary.status === "D"
      ? EmptyFile.make({})
      : NoTextChanges.make({})

  return hunks.length > MAX_PATCH_CHARS ? PatchTooLarge.make({}) : TextPatch.make({ hunks })
}

export const readDiff = (output: string): Result.Result<ReadonlyArray<ChangedFile>, string> => {
  const { summary, patch } = splitDiff(output)

  return Result.flatMap(readSummary(summary), (files) => {
    const sections = patch
      .split(/^(?=diff --git )/m)
      .filter((chunk) => chunk.startsWith("diff --git "))

    const [used, patches] = Arr.mapAccum(files, 0, (at, { status }) => {
      const end = at + (status.startsWith("T") ? 2 : 1)

      return [end, sections.slice(at, end)]
    })

    if (used !== sections.length) return Result.fail("git's patch and summary name different files")

    return Result.succeed(
      Arr.zipWith(
        files,
        patches,
        (file, fileSections) =>
          new ChangedFile({
            path: file.path,
            previousPath: file.previousPath,
            changeType: changeType(file.status),
            additions: file.additions ?? 0,
            deletions: file.deletions ?? 0,
            patch: filePatch(file, fileSections),
          }),
      ),
    )
  })
}
