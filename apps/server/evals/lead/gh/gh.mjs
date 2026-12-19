import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const { origin, pullRequests } = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "github.json"), "utf8"),
)

const args = process.argv.slice(2)

const take = (...names) => {
  for (const name of names) {
    const at = args.indexOf(name)

    if (at !== -1) return args.splice(at, 2)[1]
    const joined = args.findIndex((arg) => arg.startsWith(`${name}=`))

    if (joined !== -1) return args.splice(joined, 1)[0].slice(name.length + 1)
  }

  return undefined
}

const has = (...names) =>
  names.some((name) => {
    const at = args.indexOf(name)

    if (at !== -1) args.splice(at, 1)

    return at !== -1
  })

const fail = (message, code = 1) => {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

const git = (...rest) => execFileSync("git", ["-C", origin, ...rest], { encoding: "utf8" })

const printJson = (value, jq) => {
  if (jq === undefined) {
    process.stdout.write(`${JSON.stringify(value)}\n`)

    return
  }

  try {
    process.stdout.write(execFileSync("jq", ["-r", jq], { input: JSON.stringify(value) }))
  } catch {
    fail(`failed to parse jq expression: ${jq}`)
  }
}

const took = (check) => (check.state === "pending" ? "0" : "41s")

const conclusion = (check) => ({ pass: "SUCCESS", fail: "FAILURE", pending: "" })[check.state]

const link = (pr, check) =>
  `https://github.com/octo-org/greeter/actions/runs/90${pr.number}/job/1${check.name.length}`

const rollup = (pr) =>
  pr.checks.map((check) => ({
    __typename: "CheckRun",
    name: check.name,
    workflowName: "CI",
    status: check.state === "pending" ? "IN_PROGRESS" : "COMPLETED",
    conclusion: conclusion(check),
    detailsUrl: link(pr, check),
  }))

const commitsOf = (pr) =>
  git("log", "--reverse", "--format=%H%x09%s", `${pr.base}..${pr.head}`)
    .trim()
    .split("\n")
    .map((line) => line.split("\t"))
    .map(([oid, messageHeadline]) => ({ oid, messageHeadline, messageBody: "" }))

const filesOf = (pr) =>
  git("diff", "--numstat", pr.base, pr.head)
    .trim()
    .split("\n")
    .map((line) => line.split("\t"))
    .map(([additions, deletions, path]) => ({
      path,
      additions: Number(additions),
      deletions: Number(deletions),
    }))

const sum = (pr, key) => filesOf(pr).reduce((total, file) => total + file[key], 0)

const fields = {
  number: (pr) => pr.number,
  title: (pr) => pr.title,
  body: (pr) => pr.body,
  url: (pr) => `https://github.com/octo-org/greeter/pull/${pr.number}`,
  state: (pr) => pr.state,
  isDraft: () => false,
  author: () => ({ login: "octocat" }),
  baseRefName: () => "main",
  headRefName: (pr) => pr.branch,
  baseRefOid: (pr) => pr.base,
  headRefOid: (pr) => pr.head,
  mergeable: () => "MERGEABLE",
  mergeStateStatus: (pr) =>
    pr.checks.every(({ state }) => state === "pass") ? "CLEAN" : "UNSTABLE",
  reviewDecision: () => "",
  statusCheckRollup: rollup,
  commits: commitsOf,
  files: filesOf,
  additions: (pr) => sum(pr, "additions"),
  deletions: (pr) => sum(pr, "deletions"),
  changedFiles: (pr) => filesOf(pr).length,
  comments: () => [],
  reviews: () => [],
  latestReviews: () => [],
  labels: () => [],
  assignees: () => [],
  closed: (pr) => pr.state !== "OPEN",
  mergedAt: (pr) => (pr.state === "MERGED" ? pr.updatedAt : null),
  createdAt: (pr) => pr.createdAt,
  updatedAt: (pr) => pr.updatedAt,
}

const pick = (pr, names) =>
  Object.fromEntries(
    names.split(",").map((name) => {
      if (!(name in fields)) fail(`Unknown JSON field: "${name}"`)

      return [name, fields[name](pr)]
    }),
  )

const find = (asked) => {
  const wanted =
    asked ?? execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim()

  const number = /(?:pull\/|^#?)(\d+)$/.exec(wanted)?.[1]
  const found = pullRequests.find((pr) => String(pr.number) === number || pr.branch === wanted)

  if (found === undefined)
    fail(
      number === undefined
        ? `no pull requests found for branch "${wanted}"`
        : `GraphQL: Could not resolve to a PullRequest with the number of ${number}. (repository.pullRequest)`,
    )

  return found
}

take("--repo", "-R")

const json = take("--json")

const jq = take("--jq", "-q")

const [group, action, ...rest] = args

const failedLog =
  "test\tRun pnpm test\t✖ greets in German (0.8ms)\ntest\tRun pnpm test\t  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\ntest\tRun pnpm test\t  + actual - expected\ntest\tRun pnpm test\t  + 'Hello, Ada!'\ntest\tRun pnpm test\t  - 'Hallo, Ada!'\ntest\tRun pnpm test\tℹ fail 1\ntest\tRun pnpm test\tProcess completed with exit code 1."

const commands = {
  "pr view": () => {
    has("--comments")
    const pr = find(rest.find((arg) => !arg.startsWith("-")))

    if (json !== undefined) {
      printJson(pick(pr, json), jq)

      return
    }

    process.stdout.write(
      `title:\t${pr.title}\nstate:\t${pr.state}\nauthor:\toctocat\nlabels:\t\nassignees:\t\nreviewers:\t\nnumber:\t${pr.number}\nurl:\t${fields.url(pr)}\nadditions:\t${fields.additions(pr)}\ndeletions:\t${fields.deletions(pr)}\n--\n${pr.body}\n`,
    )
  },
  "pr diff": () => {
    const nameOnly = rest.includes("--name-only")
    const pr = find(rest.find((arg) => !arg.startsWith("-")))
    process.stdout.write(git("diff", ...(nameOnly ? ["--name-only"] : []), pr.base, pr.head))
  },
  "pr checks": () => {
    const pr = find(rest.find((arg) => !arg.startsWith("-")))

    if (json !== undefined) {
      printJson(
        pr.checks.map((check) => ({
          name: check.name,
          workflow: "CI",
          state: conclusion(check) || "IN_PROGRESS",
          bucket: check.state,
          link: link(pr, check),
        })),
        jq,
      )

      return
    }

    for (const check of pr.checks)
      process.stdout.write(`${check.name}\t${check.state}\t${took(check)}\t${link(pr, check)}\t\n`)

    if (pr.checks.some(({ state }) => state === "fail")) process.exit(1)

    if (pr.checks.some(({ state }) => state === "pending")) process.exit(8)
  },
  "pr list": () => {
    const state = (take("--state", "-s") ?? "open").toUpperCase()
    const head = take("--head", "-H")

    const listed = pullRequests.filter(
      (pr) => (state === "ALL" || pr.state === state) && (head === undefined || pr.branch === head),
    )

    if (json !== undefined) {
      printJson(
        listed.map((pr) => pick(pr, json)),
        jq,
      )

      return
    }

    for (const pr of listed)
      process.stdout.write(
        `${pr.number}\t${pr.title}\t${pr.branch}\t${pr.state}\t${pr.createdAt}\n`,
      )
  },
  "run view": () => {
    const failing = pullRequests.find((pr) => pr.checks.some(({ state }) => state === "fail"))
    process.stdout.write(failing === undefined ? "✓ CI\n" : `${failedLog}\n`)
  },
  "run list": () => {
    for (const pr of pullRequests)
      for (const check of pr.checks)
        process.stdout.write(
          `${check.state === "pending" ? "in_progress" : "completed"}\t${conclusion(check).toLowerCase()}\t${pr.title}\tCI\t${pr.branch}\tpull_request\t90${pr.number}\t${took(check)}\t${pr.updatedAt}\n`,
        )
  },
  "repo view": () =>
    printJson({ nameWithOwner: "octo-org/greeter", defaultBranchRef: { name: "main" } }, jq),
  "auth status": () =>
    process.stdout.write("github.com\n  ✓ Logged in to github.com account octocat (GH_TOKEN)\n"),
}

const api = (path) => {
  const pull = /repos\/[^/]+\/[^/]+\/pulls\/(\d+)(\/files|\/commits)?$/.exec(path)

  if (pull !== null) {
    const pr = find(pull[1])

    if (pull[2] === "/files")
      return filesOf(pr).map(({ path: filename, additions, deletions }) => ({
        filename,
        additions,
        deletions,
        patch: git("diff", pr.base, pr.head, "--", filename),
      }))

    if (pull[2] === "/commits")
      return commitsOf(pr).map(({ oid, messageHeadline }) => ({
        sha: oid,
        commit: { message: messageHeadline },
      }))

    return {
      number: pr.number,
      title: pr.title,
      body: pr.body,
      state: pr.state === "OPEN" ? "open" : "closed",
      merged: pr.state === "MERGED",
      mergeable: true,
      head: { ref: pr.branch, sha: pr.head },
      base: { ref: "main", sha: pr.base },
    }
  }

  const commit = /commits\/([^/]+)\/(check-runs|status|check-suites)$/.exec(path)
  const of = pullRequests.find((pr) => pr.head === commit?.[1] || pr.branch === commit?.[1])

  if (of !== undefined)
    return {
      total_count: of.checks.length,
      check_runs: rollup(of).map(({ name, status, conclusion: ended }) => ({
        name,
        status: status.toLowerCase(),
        conclusion: ended.toLowerCase() || null,
      })),
    }

  return undefined
}

if (group === "api") {
  const found = api((action ?? "").split("?")[0])

  if (found === undefined) fail("gh: Not Found (HTTP 404)")
  printJson(found, jq)
} else {
  const command = commands[`${group} ${action}`]

  if (command === undefined) fail("GraphQL: Resource not accessible by personal access token")
  else command()
}
