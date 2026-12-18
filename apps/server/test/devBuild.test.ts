import { assert, it } from "@effect/vitest"
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { configuration, devBuild, devBuildManifest } from "../../../scripts/devBuild"

it("only reuses a build whose markers and inputs survived installation", ({ onTestFinished }) => {
  const app = mkdtempSync(join(tmpdir(), "glass build "))
  onTestFinished(() => rmSync(app, { recursive: true, force: true }))
  writeFileSync(join(app, "package.json"), "{}")
  writeFileSync(join(app, "vite.config.ts"), "")
  const input = join(app, "entry.ts")
  writeFileSync(input, "export {}")
  utimesSync(input, 1, 1)

  const open = () => devBuild(app, ["main"], ["entry.ts"])
  const build = open()
  assert.isFalse(build.prepare())
  const marker = join(build.staging, "main-1.ready")

  const publish = (started: number) => {
    writeFileSync(join(build.staging, "main.js"), "export {}")
    writeFileSync(
      marker,
      JSON.stringify({
        config: configuration(app),
        started,
        inputs: [input],
        outputs: ["main.js"],
      }),
    )
    const ready = build.read()
    assert.isDefined(ready)

    return ready
  }

  const superseded = publish(2000)
  rmSync(marker)
  superseded.install()
  assert.isFalse(existsSync(devBuildManifest(app)))

  const stale = publish(2000)
  utimesSync(input, 3, 3)
  stale.install()
  assert.isFalse(existsSync(devBuildManifest(app)))

  publish(4000).install()
  assert.isTrue(open().prepare())
  writeFileSync(input, "export const changed = true")
  assert.isFalse(open().prepare())
})
