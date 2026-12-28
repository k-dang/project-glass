export interface SkillReference {
  readonly name: string
  readonly start: number
  readonly end: number
}

const REFERENCE = /(?<=(?:^|\s)[*~([{"'“‘«]*)\$(\S+)/g

const CLOSING = /[*~.,;:!?…)\]}"'’”»]$/

const offeredName = (word: string, skills: Pick<ReadonlySet<string>, "has">) => {
  let name = word

  while (!skills.has(name) && CLOSING.test(name)) name = name.slice(0, -1)

  return skills.has(name) ? name : null
}

export const skillReferences = (
  text: string,
  skills: Pick<ReadonlySet<string>, "has">,
): ReadonlyArray<SkillReference> =>
  [...text.matchAll(REFERENCE)].flatMap(({ 1: word = "", index }) => {
    const name = offeredName(word, skills)

    return name === null ? [] : [{ name, start: index, end: index + 1 + name.length }]
  })

export const mayReferenceSkills = (text: string) => text.search(REFERENCE) !== -1
