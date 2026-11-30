import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

export const skillFile = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nUse ${name} well.\n`

export const writeFile = (path: string, contents: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
}
