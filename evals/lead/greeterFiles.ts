import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { filesIn } from "../../apps/server/test/filesIn.ts"
import type { Files } from "./model.ts"

const source = fileURLToPath(new URL("greeter", import.meta.url))

export const greeter: Files = Object.fromEntries(
  filesIn(source).map((path) => [
    path,
    readFileSync(join(source, path), "utf8").replaceAll("\r\n", "\n"),
  ]),
)
