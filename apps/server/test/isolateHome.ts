import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { removeFolder } from "../src/removeFolder.ts"

export default function isolateHome() {
  const folder = mkdtempSync(join(tmpdir(), "glass-run-"))
  const home = join(folder, "home")
  mkdirSync(home)

  const paths = { HOME: home, USERPROFILE: home, TMPDIR: folder, TEMP: folder, TMP: folder }
  const original = Object.keys(paths).map((name) => [name, process.env[name]] as const)
  Object.assign(process.env, paths)

  return async () => {
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }

    try {
      await removeFolder(folder, 10)
    } catch (error) {
      console.warn(`Couldn't remove the test run's folder ${folder}`, error)
    }
  }
}

export const realHome = () => userInfo().homedir
