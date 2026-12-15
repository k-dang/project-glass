import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"

const homeVariables = ["HOME", "USERPROFILE"]

const tempVariables = ["TMPDIR", "TEMP", "TMP"]

export default function isolateHome() {
  const original = [...homeVariables, ...tempVariables].map(
    (name) => [name, process.env[name]] as const,
  )

  const folder = mkdtempSync(join(tmpdir(), "glass-run-"))
  const home = join(folder, "home")
  mkdirSync(home)

  for (const name of homeVariables) process.env[name] = home

  for (const name of tempVariables) process.env[name] = folder

  return () => {
    // WARNING: In watch mode a config change makes Vitest tear down and set up again in this process, so the next setup must not find the temp variables pointing at the removed folder.
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }

    // WARNING: Windows locks a folder while a leftover process runs in it. rmSync gives up after its retries, but the promise rm restarts them at every folder level and can hang the run.
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 10 })
    } catch (error) {
      console.warn(`Couldn't remove the test run's folder ${folder}`, error)
    }
  }
}

export const realHome = () => userInfo().homedir
