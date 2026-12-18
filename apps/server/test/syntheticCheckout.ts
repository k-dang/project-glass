import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export const syntheticHead = "1".repeat(40)

const branchFile = (folder: string) => join(folder, ".glass-test-branch")

export const syntheticCheckout = (folder: string, branch: string) => {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, "README.md"), "# greeter\n")
  writeFileSync(branchFile(folder), branch)
}

export const syntheticBranch = (folder: string) =>
  existsSync(branchFile(folder)) ? readFileSync(branchFile(folder), "utf8") : undefined
