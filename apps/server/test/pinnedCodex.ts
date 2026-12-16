import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

export const pinnedCodex = () => {
  // WARNING: @openai/codex itself would put a codex command on pnpm's PATH, ahead of the one recordings run.
  const platform = createRequire(import.meta.url).resolve(
    `@openai/codex-${process.platform}-${process.arch}/package.json`,
  )

  const vendor = join(dirname(platform), "vendor")
  const [target] = readdirSync(vendor)

  return join(vendor, target!, "bin", process.platform === "win32" ? "codex.exe" : "codex")
}

// WARNING: With plugins or apps on, Codex calls github.com and chatgpt.com as it opens a thread.
const config = (url: string) => `model = "gpt-6-luna"
model_provider = "glass-test"

[model_providers.glass-test]
name = "Glass test"
base_url = "${url}/v1"
wire_api = "responses"

[features]
plugins = false
apps = false
`

export const fakeCodexEnvironment = (home: string, url: string) => {
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, "config.toml"), config(url))

  return { CODEX_HOME: home }
}
