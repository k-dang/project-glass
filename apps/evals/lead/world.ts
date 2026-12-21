import type { Issue, Note, Thread, Turn } from "@glass/contracts"
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { FakeGitHub } from "../../server/test/fakeGitHub"
import { type FakePullRequest, VIEWER } from "../../server/test/fakePullRequest"
import { gitIn } from "../../server/test/gitRepositories"

export const OWNER = "harbor-demo"

export const REPO = "shelf"

export interface Live {
  issues: ReadonlyArray<Issue>
  threads: ReadonlyArray<Thread>
  notes: ReadonlyArray<Note>
  turns: ReadonlyArray<Turn>
}

export type Edit =
  | { readonly path: string; readonly find: string; readonly replace: string }
  | { readonly path: string; readonly contents: string }

interface OpenedPullRequest {
  readonly fake: FakePullRequest
  readonly folder: string
  readonly heads: Array<string>
}

export const seedShelf = (directory: string) => {
  const origin = join(directory, "shelf-origin.git")
  const checkout = join(directory, REPO)
  const url = `https://github.com/${OWNER}/${REPO}.git`

  mkdirSync(directory, { recursive: true })
  gitIn(directory, "init", "--quiet", "--bare", "--initial-branch=main", origin)
  gitIn(directory, "clone", "--quiet", "-c", `url.${origin}.insteadOf=${url}`, url, checkout)
  cpSync(fileURLToPath(new URL("shelf", import.meta.url)), checkout, { recursive: true })
  gitIn(checkout, "config", "core.autocrlf", "false")
  gitIn(checkout, "add", ".")
  gitIn(checkout, "commit", "--quiet", "-m", "Start shelf")
  gitIn(checkout, "push", "--quiet", "origin", "HEAD:main")

  return { origin, checkout, main: gitIn(checkout, "rev-parse", "HEAD") }
}

const filesAt = (folder: string, commit: string) =>
  Object.fromEntries(
    gitIn(folder, "ls-tree", "-r", "--name-only", commit)
      .split("\n")
      .map((path) => [path, `${gitIn(folder, "show", `${commit}:${path}`)}\n`]),
  )

const compare = (folder: string, base: string, head: string) => ({
  diff: gitIn(folder, "diff", base, head),
  files: gitIn(folder, "diff", "--numstat", base, head)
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
    }),
})

export const commit = (folder: string, message: string, edits: ReadonlyArray<Edit>) => {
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

  gitIn(folder, "add", ".")
  gitIn(folder, "commit", "--quiet", "-m", message)
  gitIn(folder, "push", "--quiet", "origin", "HEAD")

  return gitIn(folder, "rev-parse", "HEAD")
}

export type World = ReturnType<typeof createWorld>

export const createWorld = (
  github: FakeGitHub,
  clone: ReturnType<typeof seedShelf>,
  ghState: string,
) => {
  const live: Live = { issues: [], threads: [], notes: [], turns: [] }
  const opened = new Map<number, OpenedPullRequest>()

  const saveGhState = () =>
    writeFileSync(
      ghState,
      JSON.stringify({
        repository: `${OWNER}/${REPO}`,
        prs: [...opened.values()].map(({ fake, folder }) => {
          const { diff, files } = compare(folder, fake.base.sha, fake.head.sha)

          return {
            diff,
            json: {
              number: fake.number,
              title: fake.title,
              body: fake.body,
              state: fake.state,
              url: fake.url,
              author: { login: VIEWER.login },
              isDraft: false,
              mergeable: "MERGEABLE",
              mergeStateStatus: "CLEAN",
              reviewDecision: "",
              headRefName: fake.headBranch,
              headRefOid: fake.head.sha,
              baseRefName: "main",
              baseRefOid: fake.base.sha,
              createdAt: fake.createdAt,
              updatedAt: fake.updatedAt,
              mergedAt: fake.mergedAt,
              files,
              additions: files.reduce((sum, { additions }) => sum + additions, 0),
              deletions: files.reduce((sum, { deletions }) => sum + deletions, 0),
              changedFiles: files.length,
              comments: [],
              reviews: [],
              commits: gitIn(folder, "log", "--format=%H %s", `${fake.base.sha}..${fake.head.sha}`)
                .split("\n")
                .map((line) => ({ oid: line.slice(0, 40), messageHeadline: line.slice(41) })),
              statusCheckRollup: [
                { name: "test", status: "COMPLETED", conclusion: "SUCCESS", workflowName: "test" },
              ],
            },
          }
        }),
      }),
    )

  saveGhState()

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
      checks: "SUCCESS",
      checkContexts: [{ kind: "CheckRun", name: "test", workflow: "test", conclusion: "SUCCESS" }],
      base: { sha: base, files: filesAt(folder, base) },
      head: { sha: head, files: filesAt(folder, head) },
      changedFiles: compare(folder, base, head).files,
    })

    opened.set(number, { fake, folder, heads: [head] })
    saveGhState()
  }

  return {
    live,
    clone,
    openPullRequest,
    openOwnPullRequest: (
      branch: string,
      number: number,
      title: string,
      body: string,
      edits: ReadonlyArray<Edit>,
    ) => {
      const folder = join(dirname(clone.checkout), branch)
      const url = `https://github.com/${OWNER}/${REPO}.git`
      gitIn(
        dirname(clone.checkout),
        "clone",
        "--quiet",
        "-c",
        `url.${clone.origin}.insteadOf=${url}`,
        "-c",
        "core.autocrlf=false",
        url,
        folder,
      )
      gitIn(folder, "checkout", "--quiet", "-b", branch)
      openPullRequest(folder, number, title, body, edits)
    },
    push: (number: number, message: string, edits: ReadonlyArray<Edit>) => {
      const { fake, folder, heads } = pullRequest(number)
      const head = commit(folder, message, edits)

      fake.push({
        head: { sha: head, files: filesAt(folder, head) },
        changedFiles: compare(folder, fake.base.sha, head).files,
      })
      heads.push(head)
      saveGhState()
    },
    merge: (number: number) => {
      const { fake, folder } = pullRequest(number)
      gitIn(folder, "push", "--quiet", "origin", "HEAD:main")
      fake.edit({ state: "MERGED" })
      saveGhState()
    },
    pullRequests: () =>
      [...opened.values()].map(({ fake, heads }) => ({
        number: fake.number,
        base: fake.base.sha,
        heads,
        state: fake.state,
      })),
  }
}
