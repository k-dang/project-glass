import { Schema } from "effect"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ThreadBranch } from "../src/agentHost/protocol.ts"

const BranchFile = Schema.fromJsonString(ThreadBranch)

const encodeBranch = Schema.encodeSync(BranchFile)

const decodeBranch = Schema.decodeSync(BranchFile)

const branchFile = (folder: string) => join(folder, ".glass-test-branch")

const writeBranch = (folder: string, branch: ThreadBranch) => {
  const next = `${branchFile(folder)}.next`
  writeFileSync(next, encodeBranch(branch))
  renameSync(next, branchFile(folder))
}

export const syntheticCheckout = (folder: string, branch: string) => {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, "README.md"), "# greeter\n")
  writeBranch(folder, { branch, visited: [] })
}

export const syntheticBranch = (folder: string) =>
  existsSync(branchFile(folder))
    ? decodeBranch(readFileSync(branchFile(folder), "utf8"))
    : undefined

export const moveBranch = (folder: string, moved: Partial<ThreadBranch>) => {
  const branch = syntheticBranch(folder)

  if (branch === undefined) throw new Error(`${folder} isn't a synthetic checkout`)
  writeBranch(folder, { ...branch, ...moved })
}
