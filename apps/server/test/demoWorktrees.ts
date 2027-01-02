import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"

const slashed = (path: string) => path.replaceAll("\\", "/")

const HEAD_REF = "ref: refs/heads/"

const gitFolderOf = (folder: string) =>
  readFileSync(join(folder, ".git"), "utf8").replace("gitdir: ", "").trim()

const readCommit = (repository: string, branch: string) =>
  readFileSync(join(repository, "refs", "heads", branch), "utf8")

const startBranch = (repository: string, branch: string, commit: string) => {
  const ref = join(repository, "refs", "heads", branch)
  mkdirSync(join(ref, ".."), { recursive: true })
  writeFileSync(ref, commit)
}

const checkOut = (gitFolder: string, branch: string) =>
  writeFileSync(join(gitFolder, "HEAD"), `${HEAD_REF}${branch}\n`)

export const addDemoWorktree = (checkout: string, folder: string, branch: string) => {
  const repository = join(checkout, ".git")
  const gitFolder = join(repository, "worktrees", basename(folder))
  const commit = readCommit(repository, "main")

  mkdirSync(folder, { recursive: true })
  mkdirSync(join(gitFolder, "logs"), { recursive: true })
  writeFileSync(join(folder, ".git"), `gitdir: ${slashed(gitFolder)}\n`)
  writeFileSync(join(gitFolder, "gitdir"), `${slashed(folder)}/.git\n`)
  writeFileSync(join(gitFolder, "commondir"), "../..\n")
  writeFileSync(
    join(gitFolder, "logs", "HEAD"),
    `${"0".repeat(40)} ${commit.trim()} Glass Test <test@glass.invalid> ${Math.floor(Date.now() / 1000)} +0000\n`,
  )
  copyFileSync(join(repository, "index"), join(gitFolder, "index"))
  copyFileSync(join(checkout, "README.md"), join(folder, "README.md"))
  startBranch(repository, branch, commit)
  checkOut(gitFolder, branch)
}

export const switchToNewBranch = (folder: string, branch: string) => {
  const gitFolder = gitFolderOf(folder)
  const repository = join(gitFolder, "..", "..")

  startBranch(repository, branch, readCommit(repository, demoBranchIn(folder)))
  checkOut(gitFolder, branch)
}

export const demoBranchIn = (folder: string) =>
  readFileSync(join(gitFolderOf(folder), "HEAD"), "utf8")
    .trim()
    .slice(HEAD_REF.length)
