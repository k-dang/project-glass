import { Effect, Schema } from "effect"
import { readFileSync, writeFileSync } from "node:fs"
import {
  type FakeGitHub,
  type FakeGitHubRequest,
  startFakeGitHub,
} from "../../../../apps/server/test/fakeGitHub.ts"
import { VIEWER, wideFiles, wideTitle } from "../../../../apps/server/test/fakePullRequest.ts"

export const FAKE_MODES = ["ok", "401", "500", "down", "busy-500", "lose-draft-replies"] as const

const FakeMode = Schema.Literals(FAKE_MODES)

export const isFakeMode = Schema.is(FakeMode)

const decodeMode = Schema.decodeUnknownSync(FakeMode)

const DRAFT_WRITES: ReadonlySet<string | undefined> = new Set([
  "AddPullRequestReviewThread",
  "UpdatePullRequestReviewComment",
  "DeletePullRequestReviewComment",
])

const samples = [
  {
    number: 101,
    list: "needs-review",
    title: wideTitle(150),
    author: "mona",
    isDraft: false,
    checks: "SUCCESS",
    wide: true,
  },
  {
    number: 100,
    list: "needs-review",
    title: "Retry Draft saves after a dropped connection",
    author: "mona",
    isDraft: false,
    checks: "SUCCESS",
    mergeQueue: true,
  },
  {
    number: 99,
    list: "needs-review",
    title: "Group changed files by folder in the tree and keep the selection when filtering",
    author: "hubot",
    isDraft: false,
    checks: "FAILURE",
    mergeStateStatus: "BLOCKED",
  },
  {
    number: 98,
    list: "needs-review",
    title: "Show outdated review threads under their file",
    author: "monalisa",
    isDraft: false,
    checks: "PENDING",
    mergeQueue: true,
    mergeStateStatus: "BLOCKED",
  },
  {
    number: 97,
    list: "needs-review",
    title: "Bump effect",
    author: "dependabot",
    isDraft: false,
    checks: null,
  },
  {
    number: 96,
    list: "my-prs",
    title: "Sketch the inbox",
    author: VIEWER.login,
    isDraft: true,
    checks: "PENDING",
  },
  {
    number: 95,
    list: "my-prs",
    title: "Cache followed repositories",
    author: VIEWER.login,
    isDraft: false,
    checks: "SUCCESS",
  },
  {
    number: 94,
    list: "reviewing",
    title: "Collapse resolved review threads",
    author: "mona",
    isDraft: false,
    checks: "SUCCESS",
  },
] as const

const ownerAndRepo = (match: RegExpExecArray | null) => {
  const [, owner, repo] = match ?? []

  return owner === undefined || repo === undefined ? undefined : ([owner, repo] as const)
}

const repositoryOf = ({ path, graphql }: FakeGitHubRequest) => {
  switch (graphql?.operationName) {
    case "RepositoryPullRequests":
    case "PullRequest":
    case "TourInput":
      return [graphql.variables.owner, graphql.variables.name] as const
    case "SearchPullRequests": {
      return ownerAndRepo(/repo:([^/\s]+)\/(\S+)/.exec(graphql.variables.query))
    }

    default: {
      return ownerAndRepo(/^\/repos\/([^/]+)\/([^/]+)\//.exec(path))
    }
  }
}

const wideChangedFiles = () => {
  const files = wideFiles(150)

  const side = (key: "base" | "head") =>
    Object.fromEntries(
      files.flatMap((file) => (file[key] === null ? [] : [[file.path, file[key]]])),
    )

  return { changed: files.map((file) => file.change), base: side("base"), head: side("head") }
}

const busySamples = () => {
  const needsReview = samples.filter((pr) => pr.list === "needs-review")
  const others = samples.filter((pr) => pr.list !== "needs-review")

  return [
    ...Array.from({ length: 134 }, (_, index) => index).flatMap((index) => {
      const sample = needsReview[index % needsReview.length]

      return sample === undefined ? [] : [{ ...sample, number: 134 - index }]
    }),
    ...others.map((pr, index) => ({ ...pr, number: 135 + index })),
  ]
}

const samplesFor = (repo: string) => {
  switch (repo) {
    case "quiet":
      return []
    case "busy":
      return busySamples()
    default:
      return samples
  }
}

const seedRepository = (github: FakeGitHub, owner: string, repo: string) => {
  const pullRequests = samplesFor(repo)

  const now = Date.now()
  const patch = "@@ -1 +1 @@\n-hello\n+hello name"

  for (const [index, sample] of pullRequests.entries()) {
    const wide = "wide" in sample && sample.wide ? wideChangedFiles() : undefined

    const pr = github.seedPullRequest({
      ...sample,
      owner,
      repo,
      title: repo === "busy" ? `${sample.title} (${sample.number})` : sample.title,
      updatedAt: new Date(now - (index + 1) * 3_600_000).toISOString(),
      requestedReviewers: sample.list === "needs-review" ? [VIEWER.login] : [],
      base: { sha: "b0", files: wide?.base ?? { "greet.ts": "hello\n" } },
      head: { sha: "h1", files: wide?.head ?? { "greet.ts": "hello name\n" } },
      changedFiles: wide?.changed ?? [
        { path: "greet.ts", status: "modified", additions: 1, deletions: 1, patch },
      ],
    })

    if (sample.list === "reviewing") {
      pr.addDraft({ path: "greet.ts", line: 1, side: "RIGHT", body: "Why names?", diffHunk: patch })
    }

    if (sample.list === "my-prs" && !sample.isDraft) {
      const reviewThread = pr.addReviewThread({
        path: "greet.ts",
        line: 1,
        side: "RIGHT",
        diffHunk: patch,
        comments: [{ author: "mona", bodyHtml: "<p>Cache the list, or the lookup?</p>" }],
      })

      for (const comment of reviewThread.comments) pr.react(comment.id, "EYES", "hubot")
    }
  }
}

const startVerificationGitHub = Effect.fnUntraced(function* (modeFile: string) {
  const seeded = new Set<string>()

  return yield* startFakeGitHub({
    beforeRequest: (request, github) => {
      const mode = decodeMode(readFileSync(modeFile, "utf8").trim())
      console.log(
        [request.method, request.path, request.graphql?.operationName, "->", mode]
          .filter((part) => part !== undefined)
          .join(" "),
      )

      const repository = repositoryOf(request)

      if (repository !== undefined) {
        const [owner, repo] = repository
        const key = `${owner}/${repo}`.toLowerCase()

        if (!seeded.has(key)) {
          seeded.add(key)
          seedRepository(github, owner, repo)
        }
      }

      switch (mode) {
        case "401":
          return 401
        case "500":
          return 500
        case "down":
          return "disconnect"
        case "lose-draft-replies":
          return DRAFT_WRITES.has(request.graphql?.operationName) ? "lose-reply" : undefined
        case "busy-500":
          return repository?.[1] === "busy" &&
            (request.graphql?.operationName === "RepositoryPullRequests" ||
              request.graphql?.operationName === "SearchPullRequests")
            ? 500
            : undefined
        case "ok":
          break
      }

      return undefined
    },
  })
})

export const serveFakeGitHub = (modeFile: string, readyFile: string) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const github = yield* startVerificationGitHub(modeFile)
        writeFileSync(readyFile, JSON.stringify({ port: Number(new URL(github.url).port) }))

        return yield* Effect.never
      }),
    ),
  )
