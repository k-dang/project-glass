import { Schema } from "effect"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ThreadBranch } from "../src/agentHost/protocol.ts"

const BranchFile = Schema.fromJsonString(ThreadBranch)

const encodeBranch = Schema.encodeSync(BranchFile)

const decodeBranch = Schema.decodeSync(BranchFile)

const branchFile = (folder: string) => join(folder, ".glass-test-branch")

const newCommit = () => randomBytes(20).toString("hex")

const writeBranch = (folder: string, branch: ThreadBranch) => {
  const next = `${branchFile(folder)}.next`
  writeFileSync(next, encodeBranch(branch))
  renameSync(next, branchFile(folder))
}

export const syntheticCheckout = (folder: string, branch: string) => {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, "README.md"), "# greeter\n")
  writeBranch(folder, { branch, visited: [], commit: newCommit(), changed: false })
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

export const commitIn = (folder: string) => {
  const commit = newCommit()
  moveBranch(folder, { commit, changed: true })

  return commit
}
