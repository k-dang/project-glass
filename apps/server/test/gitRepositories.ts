import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { isolatedGitEnv } from "../src/gitEnv.ts"

const env = {
  ...isolatedGitEnv(),
  GIT_AUTHOR_NAME: "Glass Test",
  GIT_AUTHOR_EMAIL: "test@glass.invalid",
  GIT_COMMITTER_NAME: "Glass Test",
  GIT_COMMITTER_EMAIL: "test@glass.invalid",
}

export const gitIn = (cwd: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", args, { cwd, env, encoding: "utf8", windowsHide: true }).trim()

export const fastImportData = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`

export const seedClone = (directory: string, owner: string, repo: string) => {
  const origin = join(directory, `${repo}-origin.git`)
  const checkout = join(directory, repo)
  const url = `https://github.com/${owner}/${repo}.git`
  const now = Math.floor(Date.now() / 1000)

  mkdirSync(directory, { recursive: true })
  gitIn(directory, "init", "--quiet", "--bare", "--initial-branch=main", origin)

  const main = execFileSync("git", ["-C", origin, "fast-import", "--quiet"], {
    env,
    windowsHide: true,
    encoding: "utf8",
    input: [
      "commit refs/heads/main\nmark :1\n",
      `committer ${env.GIT_COMMITTER_NAME} <${env.GIT_COMMITTER_EMAIL}> ${now} +0000\n`,
      fastImportData("Start"),
      `M 100644 inline README.md\n${fastImportData(`# ${repo}\n`)}`,
      "reset refs/heads/develop\nfrom :1\n",
      "get-mark :1\n",
    ].join(""),
  })

  // WARNING: Each Thread fetch otherwise spawns Git maintenance for this disposable clone.
  gitIn(
    directory,
    "clone",
    "--quiet",
    "-c",
    "maintenance.auto=false",
    "-c",
    `url.${origin}.insteadOf=${url}`,
    url,
    checkout,
  )

  return { checkout, origin, main: main.trim() }
}
