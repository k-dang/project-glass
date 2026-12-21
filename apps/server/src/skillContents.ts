import { Option, Result, Schema } from "effect"
import { parse } from "yaml"

const SKILL_FILE = "SKILL.md"

export const claimFolder = (taken: Set<string>, wanted: string) => {
  let folder = wanted

  for (let suffix = 2; taken.has(folder); suffix++) folder = `${wanted}-${suffix}`

  taken.add(folder)

  return folder
}

export const lastSegment = (path: string) => path.slice(path.lastIndexOf("/") + 1)

const skillFolderOf = (path: string) =>
  path.endsWith(`/${SKILL_FILE}`) ? path.slice(0, -SKILL_FILE.length - 1) : undefined

const foldersAround = (path: string) => {
  const segments = path.split("/")

  return segments.slice(0, -1).map((_, index) => segments.slice(0, index + 1).join("/"))
}

export const filesBySkill = <A extends { readonly path: string }>(files: ReadonlyArray<A>) => {
  const skillFolders = new Set(files.flatMap(({ path }) => skillFolderOf(path) ?? []))

  const owned = files.flatMap((file) => {
    const folder = foldersAround(file.path).find((candidate) => skillFolders.has(candidate))

    return folder === undefined ? [] : [{ folder, file }]
  })

  return new Map(
    [...Map.groupBy(owned, ({ folder }) => folder)]
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([folder, entries]) => [folder, entries.map(({ file }) => file)]),
  )
}

const frontmatterOf = (text: string) =>
  /^﻿?---\r?\n([\s\S]*?)\r?\n?---[ \t]*(?:\r?\n|$)/.exec(text)?.[1]

const SkillText = Schema.Trim.pipe(Schema.decodeTo(Schema.NonEmptyString))

const decodeSkill = Schema.decodeUnknownOption(
  Schema.Struct({ name: Schema.String, description: SkillText }),
)

export type Skill = { readonly name: string; readonly description: string }

export const readSkill = (text: string): Skill | undefined => {
  const frontmatter = frontmatterOf(text)

  if (frontmatter === undefined) return undefined

  const fields = Result.try(() => parse(frontmatter))

  if (Result.isFailure(fields)) return undefined

  const skill = Option.getOrUndefined(decodeSkill(fields.success))

  return skill?.name && skill.name === skill.name.trim() ? skill : undefined
}
