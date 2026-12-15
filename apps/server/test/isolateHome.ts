import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"

export default function isolateHome() {
  const folder = mkdtempSync(join(tmpdir(), "glass-run-"))
  const home = join(folder, "home")
  mkdirSync(home)

  for (const name of ["HOME", "USERPROFILE"]) process.env[name] = home

  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = folder

  return () => {
    // WARNING: Windows locks a folder while a leftover process runs in it. rmSync gives up after its retries, but the promise rm restarts them at every folder level and can hang the run.
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 10 })
    } catch (error) {
      console.warn(`Couldn't remove the test run's folder ${folder}`, error)
    }
  }
}

export const realHome = () => userInfo().homedir
