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

const took = ({ check }) => (check === "pending" ? "0" : "41s")

const conclusion = ({ check }) => ({ pass: "SUCCESS", fail: "FAILURE", pending: "" })[check]

const runId = (pr) => 9000 + pr.number

const link = (pr) => `https://github.com/octo-org/greeter/actions/runs/${runId(pr)}/job/14`

const rollup = (pr) => [
  {
    __typename: "CheckRun",
    name: "test",
    workflowName: "CI",
    status: pr.check === "pending" ? "IN_PROGRESS" : "COMPLETED",
    conclusion: conclusion(pr),
    detailsUrl: link(pr),
  },
]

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

const pullRequestFields = {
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
  mergeStateStatus: (pr) => (pr.check === "pass" ? "CLEAN" : "UNSTABLE"),
  reviewDecision: () => "",
  statusCheckRollup: rollup,
  commits: commitsOf,
  files: filesOf,
  additions: (pr) => sum(pr, "additions"),
  deletions: (pr) => sum(pr, "deletions"),
  changedFiles: (pr) => filesOf(pr).length,
}

const runFields = {
  databaseId: runId,
  headSha: (pr) => pr.head,
  headBranch: (pr) => pr.branch,
  event: () => "pull_request",
  attempt: () => 1,
  status: (pr) => (pr.check === "pending" ? "in_progress" : "completed"),
  conclusion: (pr) => conclusion(pr).toLowerCase(),
  createdAt: (pr) => pr.createdAt,
  updatedAt: (pr) => pr.updatedAt,
  displayTitle: (pr) => pr.title,
  workflowName: () => "CI",
  url: (pr) => `https://github.com/octo-org/greeter/actions/runs/${runId(pr)}`,
}

const pick = (fields, pr, names) =>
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
    const pr = find(rest.find((arg) => !arg.startsWith("-")))

    if (json !== undefined) {
      printJson(pick(pullRequestFields, pr, json), jq)

      return
    }

    process.stdout.write(
      `title:\t${pr.title}\nstate:\t${pr.state}\nauthor:\toctocat\nlabels:\t\nassignees:\t\nreviewers:\t\nnumber:\t${pr.number}\nurl:\t${pullRequestFields.url(pr)}\nadditions:\t${pullRequestFields.additions(pr)}\ndeletions:\t${pullRequestFields.deletions(pr)}\n--\n${pr.body}\n`,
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
        [
          {
            name: "test",
            workflow: "CI",
            state: conclusion(pr) || "IN_PROGRESS",
            bucket: pr.check,
            link: link(pr),
          },
        ],
        jq,
      )

      return
    }

    process.stdout.write(`test\t${pr.check}\t${took(pr)}\t${link(pr)}\t\n`)

    if (pr.check === "fail") process.exit(1)

    if (pr.check === "pending") process.exit(8)
  },
  "run view": () => {
    const [id] = rest.filter((arg) => !arg.startsWith("-"))
    const pr = pullRequests.find((known) => runId(known) === Number(id))

    if (pr === undefined) fail("failed to get run: HTTP 404: Not Found")

    if (json !== undefined) {
      printJson(pick(runFields, pr, json), jq)

      return
    }

    process.stdout.write(pr.check === "fail" ? `${failedLog}\n` : "✓ CI\n")
  },
  "run list": () => {
    const branch = take("--branch", "-b")
    const listed = pullRequests.filter((pr) => branch === undefined || pr.branch === branch)

    if (json !== undefined) {
      printJson(
        listed.map((pr) => pick(runFields, pr, json)),
        jq,
      )

      return
    }

    for (const pr of listed)
      process.stdout.write(
        `${runFields.status(pr)}\t${runFields.conclusion(pr)}\t${pr.title}\tCI\t${pr.branch}\tpull_request\t${runId(pr)}\t${took(pr)}\t${pr.updatedAt}\n`,
      )
  },
}

const command = commands[`${group} ${action}`]

if (command === undefined) fail("GraphQL: Resource not accessible by personal access token")
else command()
