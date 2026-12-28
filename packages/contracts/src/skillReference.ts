export interface SkillReference {
  readonly name: string
  readonly start: number
  readonly end: number
}

const REFERENCE =
  /(?<=(?:^|\s)[*~([{"'“‘«]*)\$([a-zA-Z0-9][\w-]*(?::[\w-]+)*)(?=[*~.,;:!?…)\]}"'’”»]*(?:\s|$))/g

export const skillReferences = (
  text: string,
  skills: Pick<ReadonlySet<string>, "has">,
): ReadonlyArray<SkillReference> =>
  [...text.matchAll(REFERENCE)].flatMap(({ 0: whole, 1: name = "", index }) =>
    skills.has(name) ? [{ name, start: index, end: index + whole.length }] : [],
  )

export const mayReferenceSkills = (text: string) => text.search(REFERENCE) !== -1
