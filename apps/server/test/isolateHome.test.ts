import { chmodSync, existsSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assert, it } from "vite-plus/test"
import isolateHome from "./isolateHome"

const paths = () =>
  ["HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP"].map((name) => process.env[name])

it("restores the run's environment before removing its read-only files on each setup", async () => {
  const before = paths()
  const original = tmpdir()

  for (let run = 0; run < 2; run++) {
    const release = isolateHome()
    const folder = tmpdir()

    try {
      const home = join(folder, "home")
      assert.notStrictEqual(folder, original)
      assert.deepStrictEqual(paths(), [home, home, folder, folder, folder])
      const file = join(home, "object")
      writeFileSync(file, "read-only")
      chmodSync(file, 0o444)
    } finally {
      const removing = release()
      const restored = paths()
      await removing
      assert.deepStrictEqual(restored, before)
    }

    assert.isFalse(existsSync(folder))
  }
})
