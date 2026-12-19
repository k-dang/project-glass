import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Files } from "./model.ts"

const source = fileURLToPath(new URL("greeter", import.meta.url))

const filesUnder = (folder: string): Files =>
  Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true }).flatMap((entry) => {
      if (!entry.isFile()) return []

      const path = join(entry.parentPath, entry.name)
      const name = path.slice(folder.length + 1).replaceAll("\\", "/")

      return [[name, readFileSync(path, "utf8").replaceAll("\r\n", "\n")]]
    }),
  )

export const greeter = filesUnder(source)
