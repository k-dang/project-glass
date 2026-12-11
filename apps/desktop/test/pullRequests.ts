import { PullRequestRef } from "@glass/contracts"
import { Effect } from "effect"
import type { FakeChangedFile, FakePullRequestSeed } from "../../server/test/fakePullRequest"
import { FakeGitHub } from "../../server/test/rendererBackend"
import { hunks, pullRequestFields, pullRequestRef, revision } from "./workspace"

const before = "a\nb\nc\n"

const after = "a\nB\nc\n"

const modified = (path: string): FakeChangedFile => ({
  path,
  status: "modified",
  additions: 1,
  deletions: 1,
  patch: hunks,
})

const each = (paths: ReadonlyArray<string>, contents: string) =>
  Object.fromEntries(paths.map((path) => [path, contents]))

export const base = (sha: string, paths: ReadonlyArray<string> = []) => ({
  sha,
  files: each(paths, before),
})

export const diff = (
  head: string,
  paths: ReadonlyArray<string> = [],
  files: Readonly<Record<string, string>> = {},
) => ({
  head: { sha: head, files: { ...each(paths, after), ...files } },
  changedFiles: paths.map(modified),
})

export const seedGreeting = (seed: Partial<Omit<FakePullRequestSeed, "base" | "head">> = {}) =>
  Effect.map(FakeGitHub, (github) =>
    github.seedPullRequest({
      number: pullRequestRef.number,
      title: pullRequestFields.title,
      base: base(revision.base, ["greet.ts"]),
      ...diff(revision.head, ["greet.ts"]),
      ...seed,
    }),
  )

export const known = (
  repository: { readonly owner: string; readonly repo: string },
  number: number,
  title: string,
) => ({
  ref: new PullRequestRef({ owner: repository.owner, repo: repository.repo, number }),
  url: `https://github.com/${repository.owner}/${repository.repo}/pull/${number}`,
  title,
})

export type Known = ReturnType<typeof known>

export const ago = (milliseconds: number) => new Date(Date.now() - milliseconds).toISOString()
