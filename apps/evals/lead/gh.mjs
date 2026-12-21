import { spawnSync } from "node:child_process"
import { appendFileSync, readFileSync } from "node:fs"

const args = process.argv.slice(2)

appendFileSync(process.env.EVAL_GH_CALLS, `${JSON.stringify(args)}\n`)

const { repository, prs } = JSON.parse(readFileSync(process.env.EVAL_GH_STATE, "utf8"))

const fail = (message, code = 1) => {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

const flags = {}

const words = []

const withValue = new Set(
  "--json --jq -q --repo -R --state -s --limit -L --head -H --base -B --method -X --author -A --search -S --template -t --field -f -F --header".split(
    " ",
  ),
)

for (let i = 0; i < args.length; i++) {
  const [name, inline] = args[i].startsWith("--") ? args[i].split(/=(.*)/s) : [args[i]]

  if (withValue.has(name)) flags[name.replace(/^-+/, "")] = inline ?? args[++i]
  else if (name.startsWith("-")) flags[name.replace(/^-+/, "")] = true
  else words.push(name)
}

const named = flags.repo ?? flags.R

if (named !== undefined && !named.endsWith(repository))
  fail(`GraphQL: Could not resolve to a Repository with the name '${named}'. (repository)`)

const show = (value) => {
  const jq = flags.jq ?? flags.q

  if (jq === undefined) return console.log(JSON.stringify(value))

  const ran = spawnSync("jq", ["-r", "-c", jq], { input: JSON.stringify(value), encoding: "utf8" })

  if (ran.error) fail("jq isn't available; use --json without --jq")

  process.stdout.write(ran.stdout)
  process.stderr.write(ran.stderr)
  process.exit(ran.status ?? 1)
}

const picked = (pr) => {
  const fields = flags.json.split(",")
  const unknown = fields.find((field) => !(field in pr.json))

  if (unknown !== undefined)
    fail(
      `Unknown JSON field: "${unknown}"\nAvailable fields:\n  ${Object.keys(pr.json).join("\n  ")}`,
    )

  return Object.fromEntries(fields.map((field) => [field, pr.json[field]]))
}

const find = (selector) => {
  const number = Number(/(\d+)\/?$/.exec(selector ?? "")?.[1])
  const pr = prs.find(({ json }) => json.number === number || json.headRefName === selector)

  return (
    pr ??
    fail(
      `GraphQL: Could not resolve to a PullRequest with the number of ${selector}. (repository.pullRequest)`,
    )
  )
}

const [area, command, selector] = words

if (area === "pr" && command === "list") {
  const state = (flags.state ?? flags.s ?? "open").toUpperCase()
  const head = flags.head ?? flags.H

  const listed = prs.filter(
    ({ json }) =>
      (state === "ALL" || json.state === state) &&
      (head === undefined || json.headRefName === head),
  )

  if (flags.json) show(listed.map(picked))
  else
    for (const { json } of listed)
      console.log(
        [json.number, json.title, json.headRefName, json.state, json.createdAt].join("\t"),
      )
} else if (area === "pr" && command === "view") {
  const pr = find(selector)

  if (flags.json) show(picked(pr))
  else
    console.log(
      `title:\t${pr.json.title}\nstate:\t${pr.json.state}\nauthor:\t${pr.json.author.login}\nnumber:\t${pr.json.number}\nurl:\t${pr.json.url}\n--\n${pr.json.body}`,
    )
} else if (area === "pr" && command === "diff") {
  const pr = find(selector)
  console.log(flags["name-only"] ? pr.json.files.map(({ path }) => path).join("\n") : pr.diff)
} else if (area === "pr" && command === "checks") {
  const pr = find(selector)
  console.log(
    pr.json.statusCheckRollup
      .map(({ name }) => `${name}\tpass\t12s\thttps://github.com/${repository}/actions/runs/1`)
      .join("\n"),
  )
} else if (area === "api" && command.includes("/pulls/")) {
  const [, number, rest] = /\/pulls\/(\d+)\/?(.*)$/.exec(command) ?? []
  const { json } = find(number)

  if (rest === "files")
    show(
      json.files.map(({ path, additions, deletions, patch }) => ({
        filename: path,
        additions,
        deletions,
        patch,
      })),
    )
  else if (rest === "comments" || rest === "reviews") show([])
  else if (rest === "" || rest === undefined)
    show({
      number: json.number,
      title: json.title,
      body: json.body,
      state: json.state === "OPEN" ? "open" : "closed",
      merged: json.state === "MERGED",
      head: { ref: json.headRefName, sha: json.headRefOid },
      base: { ref: json.baseRefName, sha: json.baseRefOid },
      html_url: json.url,
    })
  else fail(`gh: Not Found (HTTP 404)`)
} else if (area === "api" && /\/issues\/\d+\/comments$/.test(command)) show([])
else if (area === "auth" && command === "status")
  console.log("github.com\n  ✓ Logged in to github.com account octocat")
else fail(`gh ${words.slice(0, 2).join(" ")}: HTTP 403: this token can only read pull requests`)
