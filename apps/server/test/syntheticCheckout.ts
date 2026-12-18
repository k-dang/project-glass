import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export const syntheticHead = "1".repeat(40)

export const syntheticCheckout = (folder: string, branch: string) => {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, "README.md"), "# greeter\n")
  writeFileSync(join(folder, ".glass-test-branch"), branch)
}

export const syntheticBranch = (folder: string) =>
  readFileSync(join(folder, ".glass-test-branch"), "utf8")
