import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

export default function buildBundles() {
  // WARNING: Gallery replays adapters in process. Repacking on each replay would replace bundles used by other runs.
  if (process.env["GLASS_REPLAYED_TRANSCRIPTS"] !== undefined) return

  execFileSync("pnpm", ["exec", "vp", "pack"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, GLASS_PACK_TEST: "1" },
    stdio: ["ignore", "ignore", "inherit"],
  })
}
