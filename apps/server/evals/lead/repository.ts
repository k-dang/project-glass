import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { git } from "./git.ts"
import { greeter } from "./greeterFiles.ts"
import type { Change, Files, PullRequest } from "./model.ts"

export const repository = { owner: "octo-org", repo: "greeter" } as const

const commit = (folder: string, files: Files, message: string) => {
  for (const name of readdirSync(folder))
    if (name !== ".git") rmSync(join(folder, name), { recursive: true })

  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), text)
  }

  git(folder, "add", "--all")
  git(folder, "commit", "--quiet", "--message", message)

  return git(folder, "rev-parse", "HEAD")
}

export interface SeededPullRequest extends PullRequest {
  readonly baseSha: string
  readonly shas: ReadonlyArray<string>
}

export const seedRepository = (
  folder: string,
  change: Change = (files) => files,
  pullRequests: ReadonlyArray<PullRequest> = [],
) => {
  const origin = join(folder, "greeter.git")
  const work = join(folder, "work")
  const checkout = join(folder, "greeter")
  const url = `https://github.com/${repository.owner}/${repository.repo}.git`
  const files = change(greeter)

  mkdirSync(work, { recursive: true })
  git(folder, "init", "--quiet", "--bare", "--initial-branch=main", origin)
  git(work, "init", "--quiet", "--initial-branch=main")
  git(work, "config", "core.autocrlf", "false")
  git(work, "remote", "add", "origin", origin)

  commit(
    work,
    { ...files, "CHANGELOG.md": "# Changelog\n" },
    "Greet people on the command line and on a page",
  )

  const main = commit(work, files, "Show the version at the bottom of the page")
  git(work, "switch", "--quiet", "--create", "develop")
  commit(work, { ...files, ".gitignore": "node_modules\n" }, "Ignore node_modules")

  const seeded = pullRequests.map((pullRequest): SeededPullRequest => {
    git(work, "switch", "--quiet", "--create", pullRequest.branch, main)
    let current = files

    const shas = pullRequest.commits.map(({ message, change: next }) => {
      current = next(current)

      return commit(work, current, message)
    })

    return { ...pullRequest, baseSha: main, shas }
  })

  git(work, "push", "--quiet", "origin", "main", "develop")

  for (const { branch, shas, seen = shas.length } of seeded)
    git(work, "push", "--quiet", "origin", `${shas[seen - 1]}:refs/heads/${branch}`)

  git(
    folder,
    "clone",
    "--quiet",
    "-c",
    "maintenance.auto=false",
    "-c",
    "core.autocrlf=false",
    "-c",
    `url.${origin}.insteadOf=${url}`,
    url,
    checkout,
  )

  return { origin, work, checkout, main, pullRequests: seeded }
}

const statuses = [
  { letter: "A", status: "added" },
  { letter: "D", status: "removed" },
  { letter: "M", status: "modified" },
] as const

export const pullRequestFiles = (work: string, base: string, head: string) => {
  const textAt = (sha: string) => (path: string) => git(work, "show", `${sha}:${path}`)

  const changed = git(work, "diff", "--no-renames", "--name-status", base, head)
    .split("\n")
    .map((line) => {
      const [status = "", path = ""] = line.split("\t")

      const counts = git(work, "diff", "--no-renames", "--numstat", base, head, "--", path)
      const [additions = "0", deletions = "0"] = counts.split("\t")
      const patch = git(work, "diff", "--no-renames", base, head, "--", path)

      return {
        path,
        status: statuses.find(({ letter }) => letter === status)?.status ?? "modified",
        additions: Number(additions),
        deletions: Number(deletions),
        patch: patch.slice(patch.indexOf("@@")),
      }
    })

  const contents = (sha: string) => {
    const tracked = new Set(git(work, "ls-tree", "-r", "--name-only", sha).split("\n"))

    return Object.fromEntries(
      changed.flatMap(({ path }) => (tracked.has(path) ? [[path, textAt(sha)(path)]] : [])),
    )
  }

  return { changed, base: contents(base), head: contents(head) }
}

export const copyGh = (folder: string) =>
  cpSync(fileURLToPath(new URL("gh", import.meta.url)), folder, { recursive: true })
