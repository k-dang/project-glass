import { PullRequestRef } from "@glass/contracts"
import type { FakeGitHub } from "./fakeGitHub"
import {
  type FakeChangedFile,
  type FakePullRequest,
  type FakePullRequestSeed,
  VIEWER,
  wideFiles,
  wideTitle,
} from "./fakePullRequest"

export const DEMO_REPOSITORY = { owner: "octo-org", repo: "hello-world" } as const

export const DEMO_GATEWAY_REPOSITORY = { owner: "octo-org", repo: "api-gateway" } as const

export const RATE_LIMIT_TITLE = "Rate-limit the public API"

export const SLOW_QUERY_TITLE = "Log slow database queries"

type Line = readonly [" " | "-" | "+", string]

const lines = (prefix: Line[0], ...texts: Array<string>) =>
  texts.map((text): Line => [prefix, text])

const keep = (...texts: Array<string>) => lines(" ", ...texts)

const remove = (...texts: Array<string>) => lines("-", ...texts)

const add = (...texts: Array<string>) => lines("+", ...texts)

const fileText = (texts: ReadonlyArray<string>) => `${texts.join("\n")}\n`

interface DemoFile {
  readonly path: string
  readonly base: string | null
  readonly head: string
  readonly change: FakeChangedFile
}

const modified = (path: string, diff: ReadonlyArray<Line>): DemoFile => {
  const base = diff.flatMap(([prefix, text]) => (prefix === "+" ? [] : [text]))
  const head = diff.flatMap(([prefix, text]) => (prefix === "-" ? [] : [text]))

  return {
    path,
    base: fileText(base),
    head: fileText(head),
    change: {
      path,
      status: "modified",
      additions: diff.filter(([prefix]) => prefix === "+").length,
      deletions: diff.filter(([prefix]) => prefix === "-").length,
      patch: `@@ -1,${base.length} +1,${head.length} @@\n${diff.map(([prefix, text]) => prefix + text).join("\n")}`,
    },
  }
}

const added = (path: string, texts: ReadonlyArray<string>): DemoFile => ({
  path,
  base: null,
  head: fileText(texts),
  change: {
    path,
    status: "added",
    additions: texts.length,
    patch: `@@ -0,0 +1,${texts.length} @@\n${texts.map((text) => `+${text}`).join("\n")}`,
  },
})

type CheckRun = readonly [name: string, conclusion: "SUCCESS" | "FAILURE" | "IN_PROGRESS"]

type DemoPullRequest = Omit<
  FakePullRequestSeed,
  "owner" | "bodyHtml" | "base" | "head" | "changedFiles" | "checks" | "checkContexts"
> & {
  readonly title: string
  readonly body: string
  readonly checkRuns?: ReadonlyArray<CheckRun>
}

const rollup = (runs: ReadonlyArray<CheckRun>) =>
  runs.some(([, conclusion]) => conclusion === "FAILURE")
    ? "FAILURE"
    : runs.some(([, conclusion]) => conclusion === "IN_PROGRESS")
      ? "PENDING"
      : "SUCCESS"

const slug = (title: string) => title.toLowerCase().replaceAll(/\W+/g, "-")

const seed = (
  github: FakeGitHub,
  { checkRuns, ...pr }: DemoPullRequest,
  files: ReadonlyArray<DemoFile>,
) => {
  const commit = (side: "base" | "head") => ({
    sha: `${side}-${slug(pr.title)}`,
    files: Object.fromEntries(
      files.flatMap((file) => (file[side] === null ? [] : [[file.path, file[side]]])),
    ),
  })

  return github.seedPullRequest({
    ...DEMO_REPOSITORY,
    headBranch: slug(pr.title),
    ...pr,
    bodyHtml: `<p>${pr.body}</p>`,
    ...(checkRuns && {
      checks: rollup(checkRuns),
      checkContexts: checkRuns.map(([name, conclusion]) => ({
        kind: "CheckRun" as const,
        name,
        workflow: "CI",
        ...(conclusion === "IN_PROGRESS"
          ? { status: "IN_PROGRESS" as const }
          : { status: "COMPLETED" as const, conclusion }),
      })),
    }),
    base: commit("base"),
    head: commit("head"),
    changedFiles: files.map((file) => file.change),
  })
}

export const rateLimitFiles = [
  modified("src/server/middleware.ts", [
    ...keep('import type { Handler, Request } from "./http"'),
    ...add('import { type Bucket, createBucket, retryAfter, take } from "../rateLimit/bucket"'),
    ...add('import type { RateLimitConfig } from "../config/schema"'),
    ...keep("", "export const logRequests = (next: Handler): Handler => async (request) => {"),
    ...keep("  const started = Date.now()", "  const response = await next(request)", ""),
    ...keep("  console.log(request.method, request.path, response.status, Date.now() - started)"),
    ...keep("", "  return response", "}", ""),
    ...remove("export const middleware = (next: Handler) => logRequests(next)"),
    ...add(
      'const clientKey = (request: Request) => request.headers.get("x-api-key") ?? request.ip',
      "",
      "export const limitRequests = (config: RateLimitConfig) => (next: Handler): Handler => {",
      "  const buckets = new Map<string, Bucket>()",
      "",
      "  return async (request) => {",
      "    const key = clientKey(request)",
      "    const now = Date.now()",
      "    const bucket = buckets.get(key) ?? createBucket(config.burst, config.perSecond, now)",
      "",
      "    buckets.set(key, bucket)",
      "",
      "    if (!take(bucket, now)) {",
      '      return new Response("Too many requests", {',
      "        status: 429,",
      '        headers: { "retry-after": String(retryAfter(bucket)) },',
      "      })",
      "    }",
      "",
      "    return next(request)",
      "  }",
      "}",
      "",
      "export const middleware = (config: RateLimitConfig) => (next: Handler) =>",
      "  logRequests(config.enabled ? limitRequests(config)(next) : next)",
    ),
  ]),
  modified("src/server/middleware.test.ts", [
    ...keep('import { expect, it } from "vitest"'),
    ...remove('import { middleware } from "./middleware"'),
    ...add('import { limitRequests, middleware } from "./middleware"'),
    ...keep('import { fakeRequest, ok } from "./testing"', ""),
    ...keep('it("passes requests through", async () => {'),
    ...remove("  const response = await middleware(ok)(fakeRequest())"),
    ...add(
      "  const config = { enabled: false, burst: 1, perSecond: 1 }",
      "  const response = await middleware(config)(ok)(fakeRequest())",
    ),
    ...keep("", "  expect(response.status).toBe(200)", "})"),
    ...add(
      "",
      'it("answers 429 with retry-after once a client runs out", async () => {',
      "  const handler = limitRequests({ enabled: true, burst: 1, perSecond: 1 })(ok)",
      "",
      '  await handler(fakeRequest({ apiKey: "a" }))',
      '  const limited = await handler(fakeRequest({ apiKey: "a" }))',
      "",
      "  expect(limited.status).toBe(429)",
      '  expect(limited.headers.get("retry-after")).toBe("1")',
      "})",
    ),
  ]),
  added("src/rateLimit/bucket.ts", [
    "export interface Bucket {",
    "  readonly capacity: number",
    "  readonly refillPerSecond: number",
    "  tokens: number",
    "  updatedAt: number",
    "}",
    "",
    "export const createBucket = (capacity: number, refillPerSecond: number, now: number): Bucket => ({",
    "  capacity,",
    "  refillPerSecond,",
    "  tokens: capacity,",
    "  updatedAt: now,",
    "})",
    "",
    "/** Refills the bucket for the time since it was last used, then takes one token if it can. */",
    "export const take = (bucket: Bucket, now: number) => {",
    "  const elapsed = (now - bucket.updatedAt) / 1000",
    "",
    "  bucket.tokens = Math.min(bucket.capacity, bucket.tokens + elapsed * bucket.refillPerSecond)",
    "  bucket.updatedAt = now",
    "",
    "  if (bucket.tokens < 1) return false",
    "",
    "  bucket.tokens -= 1",
    "",
    "  return true",
    "}",
    "",
    "export const retryAfter = (bucket: Bucket) =>",
    "  Math.ceil((1 - bucket.tokens) / bucket.refillPerSecond)",
  ]),
  added("src/rateLimit/bucket.test.ts", [
    'import { expect, it } from "vitest"',
    'import { createBucket, take } from "./bucket"',
    "",
    'it("allows a burst up to capacity", () => {',
    "  const bucket = createBucket(2, 1, 0)",
    "",
    "  expect([take(bucket, 0), take(bucket, 0), take(bucket, 0)]).toEqual([true, true, false])",
    "})",
    "",
    'it("refills over time", () => {',
    "  const bucket = createBucket(1, 2, 0)",
    "",
    "  take(bucket, 0)",
    "  expect(take(bucket, 250)).toBe(false)",
    "  expect(take(bucket, 500)).toBe(true)",
    "})",
  ]),
  modified("src/config/schema.ts", [
    ...keep('import { z } from "zod"', ""),
    ...add(
      "export const RateLimitConfig = z.object({",
      "  enabled: z.boolean(),",
      "  burst: z.number().int().positive(),",
      "  perSecond: z.number().positive(),",
      "})",
      "",
      "export type RateLimitConfig = z.infer<typeof RateLimitConfig>",
      "",
    ),
    ...keep("export const Config = z.object({", "  port: z.number().int(),"),
    ...keep("  databaseUrl: z.string().url(),"),
    ...add("  rateLimit: RateLimitConfig,"),
    ...keep("})", "", "export type Config = z.infer<typeof Config>"),
  ]),
  modified("config/default.json", [
    ...keep("{", '  "port": 8080,'),
    ...remove('  "databaseUrl": "postgres://localhost/app"'),
    ...add(
      '  "databaseUrl": "postgres://localhost/app",',
      '  "rateLimit": { "enabled": true, "burst": 20, "perSecond": 5 }',
    ),
    ...keep("}"),
  ]),
  added("docs/rate-limits.md", [
    "# Rate limits",
    "",
    "The public API allows each client a burst of 20 requests, refilled at 5 per second.",
    "Clients are told apart by their `x-api-key` header, or by IP address without one.",
    "",
    "A client over its limit gets `429 Too many requests` with a `retry-after` header.",
  ]),
  modified("CHANGELOG.md", [
    ...keep("# Changelog", ""),
    ...add("## 1.5.0", "", "- Rate-limit the public API per client.", ""),
    ...keep("## 1.4.0", "", "- Log request durations."),
  ]),
  modified("package.json", [
    ...keep("{", '  "name": "public-api",'),
    ...remove('  "version": "1.4.0",'),
    ...add('  "version": "1.5.0",'),
    ...keep('  "type": "module"', "}"),
  ]),
]

interface SettledPullRequest {
  readonly title: string
  readonly body: string
  readonly files: ReadonlyArray<DemoFile>
}

export const settledPullRequests: ReadonlyArray<SettledPullRequest> = [
  {
    title: "Bump Node to 22",
    body: "Moves CI and the engines field to Node 22.",
    files: [modified(".nvmrc", [...remove("20"), ...add("22")])],
  },
  {
    title: "Drop the unused lodash dependency",
    body: "Nothing imports it anymore.",
    files: [
      modified("package.json", [
        ...keep('  "dependencies": {'),
        ...remove('    "lodash": "^4.17.21",'),
        ...keep('    "zod": "^3.23.8"', "  }"),
      ]),
    ],
  },
]

export const demoBranch = (title: string) => `demo/${slug(title)}`

export const scaledSettledPullRequest = (thread: number): SettledPullRequest => ({
  title: `Finish scaled work ${thread + 1}`,
  body: `Wraps up scaled Thread ${thread + 1}.`,
  files: [added(`src/scaled/work-${thread + 1}.ts`, [`export const work${thread + 1} = true`])],
})

const seedApproved = (
  github: FakeGitHub,
  { title, body, files }: SettledPullRequest,
  state: "OPEN" | "MERGED",
) =>
  seed(
    github,
    {
      title,
      body,
      headBranch: demoBranch(title),
      author: VIEWER.login,
      state,
      reviewDecision: "APPROVED",
      checkRuns: [["build", "SUCCESS"]],
    },
    files,
  )

export const seedMergedPullRequest = (github: FakeGitHub, pr: SettledPullRequest) =>
  seedApproved(github, pr, "MERGED")

export const seedReadyPullRequest = (github: FakeGitHub, pr: SettledPullRequest) =>
  seedApproved(github, pr, "OPEN")

export const pushRateLimitFix = (rateLimit: FakePullRequest) => {
  const path = "src/rateLimit/bucket.ts"
  const fromMain = { "src/server/errors.ts": "export class NotFound extends Error {}\n" }

  const fixed = added(
    path,
    (rateLimit.head.files[path] ?? "")
      .trimEnd()
      .replace("(now - bucket.updatedAt) / 1000", "Math.max(0, now - bucket.updatedAt) / 1000")
      .split("\n"),
  )

  rateLimit.push({
    base: { sha: "base-fixed", files: { ...rateLimit.base.files, ...fromMain } },
    head: {
      sha: "head-fixed",
      files: { ...rateLimit.head.files, ...fromMain, [path]: fixed.head },
    },
    changedFiles: rateLimit.changedFiles.map((file) => (file.path === path ? fixed.change : file)),
  })
}

export const seedDemoPullRequests = (github: FakeGitHub) => {
  const rateLimit = seed(
    github,
    {
      title: RATE_LIMIT_TITLE,
      author: "hubot",
      body: "Adds a per-client token bucket in front of the public API.",
      requestedReviewers: [VIEWER.login],
      mergeStateStatus: "BLOCKED",
      checkRuns: [
        ["build", "SUCCESS"],
        ["lint", "SUCCESS"],
        ["test", "IN_PROGRESS"],
      ],
    },
    rateLimitFiles,
  )

  rateLimit.addComment({
    author: "monalisa",
    bodyHtml: "<p>Can we ship this behind the flag first and turn it on per environment?</p>",
  })

  const proxyReviewThread = rateLimit.addReviewThread({
    path: "src/server/middleware.ts",
    line: 14,
    resolved: true,
    comments: [
      {
        author: "monalisa",
        bodyHtml: "<p>Behind the load balancer every client shares one IP.</p>",
      },
      {
        author: "hubot",
        bodyHtml: "<p>The gateway sets <code>request.ip</code> from the forwarded header.</p>",
      },
    ],
  })

  rateLimit.react(proxyReviewThread.comments[1]!.id, "THUMBS_UP", "monalisa")

  rateLimit.addReview({
    author: "monalisa",
    state: "COMMENTED",
    bodyHtml: "<p>Looks right to me; one question on the proxy case.</p>",
  })

  const readme = modified("README.md", [...remove("Helo"), ...add("Hello")])

  const readmeFix = seed(
    github,
    {
      title: "Fix the typo in the README",
      author: "monalisa",
      body: "Hello, not Helo.",
      requestedReviewers: [VIEWER.login],
      checkRuns: [["build", "SUCCESS"]],
      pendingReview: {
        drafts: [
          {
            path: "README.md",
            line: 1,
            side: "RIGHT",
            body: "Could this say Hello, world?",
            diffHunk: readme.change.patch!,
          },
        ],
      },
    },
    [readme],
  )

  const health = seed(
    github,
    {
      title: "Add a health check",
      author: VIEWER.login,
      body: "Answers ok.",
      checkRuns: [["build", "SUCCESS"]],
    },
    [added("src/health.ts", ['export const health = () => "ok"'])],
  )

  health.addReviewThread({
    path: "src/health.ts",
    line: 1,
    comments: [{ author: "hubot", bodyHtml: "<p>Does this stay this small?</p>" }],
  })

  const retries = seed(
    github,
    {
      title: "Retry failed webhook deliveries",
      author: VIEWER.login,
      body: "Retries a failed delivery up to three times.",
      reviewDecision: "CHANGES_REQUESTED",
      checkRuns: [
        ["build", "SUCCESS"],
        ["test", "FAILURE"],
      ],
    },
    [
      modified("src/webhooks/deliver.ts", [
        ...keep("export const deliver = async (url: string, body: string) => {"),
        ...remove('  await fetch(url, { method: "POST", body })'),
        ...add(
          "  for (let attempt = 1; attempt <= 3; attempt++) {",
          '    const response = await fetch(url, { method: "POST", body })',
          "",
          "    if (response.ok) return",
          "  }",
        ),
        ...keep("}"),
      ]),
    ],
  )

  retries.addReview({
    author: "monalisa",
    state: "CHANGES_REQUESTED",
    bodyHtml: "<p>Back off between attempts, or a down receiver gets three requests at once.</p>",
  })

  const slowQueries = seed(
    github,
    {
      title: SLOW_QUERY_TITLE,
      author: VIEWER.login,
      body: "Logs any query slower than 500 ms.",
      reviewDecision: "APPROVED",
      checkRuns: [
        ["build", "SUCCESS"],
        ["test", "SUCCESS"],
      ],
    },
    [
      added("src/database/slowQueries.ts", [
        "export const slowQueryMs = 500",
        "",
        "export const logIfSlow = (sql: string, ms: number) => {",
        "  if (ms > slowQueryMs) console.warn(`Slow query (${ms} ms): ${sql}`)",
        "}",
      ]),
    ],
  )

  slowQueries.addReview({ author: "hubot", state: "APPROVED", bodyHtml: "<p>Ship it.</p>" })

  const auditLog = seed(
    github,
    {
      title: "Paginate the audit log",
      author: VIEWER.login,
      body: "Returns the audit log 50 entries at a time, newest first.",
      checkRuns: [
        ["build", "SUCCESS"],
        ["lint", "FAILURE"],
        ["test", "SUCCESS"],
      ],
    },
    [
      modified("src/audit/list.ts", [
        ...remove("export const listAudit = (db: Db) =>"),
        ...remove('  db.query("select * from audit order by at desc")'),
        ...add(
          "export const pageSize = 50",
          "",
          "export const listAudit = (db: Db, before?: Date) =>",
          "  db.query(",
          '    "select * from audit where at < $1 order by at desc limit $2",',
          "    [before ?? new Date(), pageSize],",
          "  )",
        ),
      ]),
    ],
  )

  auditLog.addReviewThread({
    path: "src/audit/list.ts",
    line: 1,
    comments: [{ author: "monalisa", bodyHtml: "<p>Should the page size come from config?</p>" }],
  })

  auditLog.addReviewThread({
    path: "src/audit/list.ts",
    line: 5,
    comments: [
      { author: "hubot", bodyHtml: "<p>Two entries with the same timestamp can be skipped.</p>" },
      { author: VIEWER.login, bodyHtml: "<p>Good catch. Page on the id too?</p>" },
      { author: "hubot", bodyHtml: "<p>Yes, <code>(at, id)</code> keeps it stable.</p>" },
    ],
  })

  const requestIds = seed(
    github,
    {
      ...DEMO_GATEWAY_REPOSITORY,
      title: "Forward request ids upstream",
      author: VIEWER.login,
      body: "Passes the caller's <code>x-request-id</code> on, or makes one up.",
      reviewDecision: "CHANGES_REQUESTED",
      checkRuns: [["build", "SUCCESS"]],
    },
    [
      modified("src/proxy.ts", [
        ...keep("export const proxy = async (request: Request) => {"),
        ...add(
          '  const id = request.headers.get("x-request-id") ?? crypto.randomUUID()',
          "",
          '  request.headers.set("x-request-id", id)',
          "",
        ),
        ...keep("  return fetch(request)", "}"),
      ]),
    ],
  )

  requestIds.addReview({
    author: "monalisa",
    state: "CHANGES_REQUESTED",
    bodyHtml: "<p>Request headers are immutable here; copy the request first.</p>",
  })

  requestIds.addReviewThread({
    path: "src/proxy.ts",
    line: 2,
    comments: [{ author: "monalisa", bodyHtml: "<p>Do we trust ids from outside callers?</p>" }],
  })

  const timeouts = seed(
    github,
    {
      ...DEMO_GATEWAY_REPOSITORY,
      title: "Time out slow upstreams",
      author: VIEWER.login,
      body: "Gives up on an upstream after 10 seconds with a 504.",
      reviewDecision: "APPROVED",
      checkRuns: [
        ["build", "SUCCESS"],
        ["test", "SUCCESS"],
      ],
    },
    [
      modified("src/proxy.ts", [
        ...keep("export const proxy = async (request: Request) => {"),
        ...remove("  return fetch(request)"),
        ...add("  return fetch(request, { signal: AbortSignal.timeout(10_000) })"),
        ...keep("}"),
      ]),
    ],
  )

  timeouts.addReview({ author: "monalisa", state: "APPROVED", bodyHtml: "<p>Nice and small.</p>" })

  seed(
    github,
    {
      title: "Sketch a dark mode toggle",
      author: VIEWER.login,
      body: "Not ready: the toggle doesn't persist yet.",
      isDraft: true,
      checkRuns: [["build", "IN_PROGRESS"]],
    },
    [
      added("src/ui/darkMode.ts", [
        "export const toggleDarkMode = () =>",
        '  document.documentElement.classList.toggle("dark")',
      ]),
    ],
  )

  seed(
    github,
    {
      ...DEMO_GATEWAY_REPOSITORY,
      title: "Cache upstream responses",
      author: "monalisa",
      body: "Caches GET responses for the time their cache-control header allows.",
      requestedTeams: VIEWER.teams,
      checkRuns: [["build", "SUCCESS"]],
    },
    [
      modified("src/proxy.ts", [
        ...keep("export const proxy = async (request: Request) => {"),
        ...add(
          '  const cache = await caches.open("upstream")',
          "  const cached = await cache.match(request)",
          "",
          "  if (cached) return cached",
          "",
        ),
        ...keep("  return fetch(request)", "}"),
      ]),
    ],
  )

  return {
    reviewed: new PullRequestRef({
      owner: rateLimit.owner,
      repo: rateLimit.repo,
      number: rateLimit.number,
    }),
    readmeFix,
    health,
  }
}

const scaledCheckRuns: ReadonlyArray<ReadonlyArray<CheckRun>> = [
  [
    ["build", "SUCCESS"],
    ["test", "SUCCESS"],
  ],
  [
    ["build", "SUCCESS"],
    ["test", "FAILURE"],
  ],
  [
    ["build", "SUCCESS"],
    ["test", "IN_PROGRESS"],
  ],
]

export const seedWidePullRequest = (github: FakeGitHub, count: number) => {
  if (count === 0) return

  seed(
    github,
    {
      ...DEMO_GATEWAY_REPOSITORY,
      title: wideTitle(count),
      author: "monalisa",
      body: `Touches ${count} generated files.`,
      requestedReviewers: [VIEWER.login],
      checkRuns: [["build", "SUCCESS"]],
    },
    wideFiles(count),
  )
}

export const seedScaledPullRequests = (github: FakeGitHub, count: number) => {
  const now = Date.now()

  for (let index = 0; index < count; index++) {
    const number = index + 1
    const mine = index % 5 === 0
    const openedAt = new Date(now - (count - index) * 3_600_000).toISOString()

    seed(
      github,
      {
        ...DEMO_GATEWAY_REPOSITORY,
        title: `Tune upstream handling, part ${number}`,
        author: mine ? VIEWER.login : index % 2 === 0 ? "hubot" : "monalisa",
        body: `Part ${number} of the upstream handling work.`,
        isDraft: index % 10 === 0,
        requestedReviewers: mine ? [] : [VIEWER.login],
        checkRuns: scaledCheckRuns[index % scaledCheckRuns.length]!,
        createdAt: openedAt,
        updatedAt: openedAt,
      },
      [added(`src/upstream/part-${number}.ts`, [`export const part${number} = ${number}`])],
    )
  }
}
