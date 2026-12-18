import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { galleryReplay } from "./galleryReplay.ts"

export default function buildBundles() {
  if (galleryReplay) return

  execFileSync("pnpm", ["exec", "vp", "pack"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, GLASS_PACK_TEST: "1" },
    stdio: ["ignore", "ignore", "inherit"],
  })
}
