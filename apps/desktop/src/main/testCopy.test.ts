import { tmpdir, userInfo } from "node:os"
import { join, sep } from "node:path"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { isTestCopy } from "./testCopy"

const normalHome = userInfo().homedir

const ownHome = join(tmpdir(), "glass-own-home")

afterEach(() => vi.unstubAllEnvs())

it("counts a Glass with its own GLASS_HOME as a test copy", () => {
  expect(isTestCopy(ownHome)).toBe(true)
})

it("counts a demo, whose user home is its GLASS_HOME too, as a test copy", () => {
  vi.stubEnv("HOME", ownHome)
  vi.stubEnv("USERPROFILE", ownHome)

  expect(isTestCopy(ownHome)).toBe(true)
})

it.each([
  ["no GLASS_HOME", undefined],
  ["an empty GLASS_HOME", ""],
  ["a GLASS_HOME at the normal home", normalHome],
  [
    "a GLASS_HOME at the normal home, spelled another way",
    join(normalHome, "x") + `${sep}..${sep}`,
  ],
])("counts a Glass with %s as the everyday one", (_, glassHome) => {
  expect(isTestCopy(glassHome)).toBe(false)
})

it.runIf(process.platform === "win32")("ignores the case of a Windows home", () => {
  expect(isTestCopy(normalHome.toUpperCase())).toBe(false)
})
