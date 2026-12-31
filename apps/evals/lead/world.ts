import {
  emptyTranscript,
  Revision,
  type Note,
  type Thread,
  type Transcript,
} from "@glass/contracts"
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { FakeGitHub } from "../../server/test/fakeGitHub"
import { type FakePullRequest, VIEWER } from "../../server/test/fakePullRequest"
import { gitIn } from "../../server/test/gitRepositories"

export const OWNER = "harbor-demo"

export const REPO = "shelf"

export const API_REPO = "shelf-api"

interface Live {
  threads: ReadonlyArray<Thread>
  notes: ReadonlyArray<Note>
  transcript: Transcript
}

export type Edit =
  | { readonly path: string; readonly find: string; readonly replace: string }
  | { readonly path: string; readonly contents: string }

interface OpenedPullRequest {
  readonly fake: FakePullRequest
  readonly folder: string
}

const cloneRepository = (repo: string, origin: string, folder: string) => {
  const url = `https://github.com/${OWNER}/${repo}.git`

  gitIn(
    dirname(origin),
    "clone",
    "--quiet",
    "-c",
    `url.${origin}.insteadOf=${url}`,
    "-c",
    "core.autocrlf=false",
    url,
    folder,
  )
}

export const seedRepository = (directory: string, repo: string) => {
  const origin = join(directory, `${repo}-origin.git`)
  const checkout = join(directory, repo)

  mkdirSync(directory, { recursive: true })
  gitIn(directory, "init", "--quiet", "--bare", "--initial-branch=main", origin)
  cloneRepository(repo, origin, checkout)
  cpSync(fileURLToPath(new URL(repo, import.meta.url)), checkout, { recursive: true })
  gitIn(checkout, "add", ".")
  gitIn(checkout, "commit", "--quiet", "-m", `Start ${repo}`)
  gitIn(checkout, "push", "--quiet", "origin", "HEAD:main")

  return { repo, origin, checkout, main: gitIn(checkout, "rev-parse", "HEAD") }
}

const filesAt = (folder: string, commit: string) =>
  Object.fromEntries(
    gitIn(folder, "ls-tree", "-r", "--name-only", commit)
      .split("\n")
      .map((path) => [path, `${gitIn(folder, "show", `${commit}:${path}`)}\n`]),
  )

const changedFiles = (folder: string, base: string, head: string) =>
  gitIn(folder, "diff", "--numstat", base, head)
    .split("\n")
    .map((line) => {
      const [additions, deletions, path] = line.split("\t")
      const patch = gitIn(folder, "diff", base, head, "--", path!)

      return {
        path: path!,
        status: /^new file mode/m.test(patch) ? ("added" as const) : ("modified" as const),
        additions: Number(additions),
        deletions: Number(deletions),
        patch: patch.slice(patch.indexOf("@@")),
      }
    })

export const editFiles = (folder: string, edits: ReadonlyArray<Edit>) => {
  for (const edit of edits) {
    const path = join(folder, edit.path)

    if ("contents" in edit) {
      writeFileSync(path, edit.contents)
      continue
    }

    const before = readFileSync(path, "utf8")

    if (before.split(edit.find).length !== 2)
      throw new Error(`"${edit.find}" isn't in ${edit.path} exactly once`)

    writeFileSync(
      path,
      before.replace(edit.find, () => edit.replace),
    )
  }
}

const commit = (folder: string, message: string, edits: ReadonlyArray<Edit>) => {
  editFiles(folder, edits)
  gitIn(folder, "add", ".")
  gitIn(folder, "commit", "--quiet", "-m", message)
  gitIn(folder, "push", "--quiet", "origin", "HEAD")

  return gitIn(folder, "rev-parse", "HEAD")
}

const checksEnding = (conclusion: "SUCCESS" | "FAILURE") => ({
  checks: conclusion,
  checkContexts: [{ kind: "CheckRun" as const, name: "test", workflow: "test", conclusion }],
})

export type World = ReturnType<typeof createWorld>

export const createWorld = (github: FakeGitHub, clone: ReturnType<typeof seedRepository>) => {
  const live: Live = { threads: [], notes: [], transcript: emptyTranscript }
  const opened = new Map<number, OpenedPullRequest>()

  const pullRequest = (number: number) => {
    const found = opened.get(number)

    if (found === undefined) throw new Error(`PR #${number} isn't open`)

    return found
  }

  const openPullRequest = (
    folder: string,
    number: number,
    title: string,
    body: string,
    edits: ReadonlyArray<Edit>,
    checks: "SUCCESS" | "FAILURE" = "SUCCESS",
  ) => {
    const base = gitIn(folder, "rev-parse", "origin/main")
    const head = commit(folder, title, edits)

    const fake = github.seedPullRequest({
      owner: OWNER,
      repo: REPO,
      number,
      title,
      body,
      bodyHtml: `<p>${body}</p>`,
      author: VIEWER.login,
      headBranch: gitIn(folder, "rev-parse", "--abbrev-ref", "HEAD"),
      ...checksEnding(checks),
      base: { sha: base, files: filesAt(folder, base) },
      head: { sha: head, files: filesAt(folder, head) },
      changedFiles: changedFiles(folder, base, head),
    })

    opened.set(number, { fake, folder })
  }

  return {
    live,
    clone,
    openPullRequest,
    push: (number: number, message: string, edits: ReadonlyArray<Edit>) => {
      const { fake, folder } = pullRequest(number)
      const head = commit(folder, message, edits)

      fake.push({
        head: { sha: head, files: filesAt(folder, head) },
        changedFiles: changedFiles(folder, fake.base.sha, head),
      })
      Object.assign(fake, checksEnding("SUCCESS"))
    },
    describe: (number: number, body: string) => pullRequest(number).fake.describe(body),
    merge: (number: number) => {
      const found = opened.get(number)

      if (found === undefined) return undefined

      const { id, base, head } = found.fake

      gitIn(found.folder, "push", "--quiet", "origin", `${head.sha}:main`)

      return { id, revision: new Revision({ base: base.sha, head: head.sha }) }
    },
    pullRequests: () =>
      [...opened.values()].map(({ fake }) => ({
        number: fake.number,
        head: fake.head.sha,
        merged: fake.state === "MERGED",
      })),
  }
}
