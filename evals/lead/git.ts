import { execFileSync } from "node:child_process"
import { isolatedGitEnv } from "../../apps/server/src/gitEnv.ts"

const author = {
  GIT_AUTHOR_NAME: "Robin Vale",
  GIT_AUTHOR_EMAIL: "robin@example.com",
  GIT_COMMITTER_NAME: "Robin Vale",
  GIT_COMMITTER_EMAIL: "robin@example.com",
}

export const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", args, {
    cwd,
    env: { ...isolatedGitEnv(), ...author },
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd()
