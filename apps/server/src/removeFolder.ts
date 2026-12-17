import { Predicate } from "effect"
import { rm } from "node:fs/promises"
import { setTimeout as delay } from "node:timers/promises"

const transient = new Set(["EBUSY", "ENOTEMPTY", "EPERM", "EACCES", "EMFILE", "ENFILE"])

export const removeFolder = async (folder: string, retries: number) => {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(folder, { recursive: true, force: true })

      return
    } catch (error) {
      if (
        attempt >= retries ||
        !Predicate.hasProperty(error, "code") ||
        !Predicate.isString(error.code) ||
        !transient.has(error.code)
      )
        throw error

      await delay(100 * (attempt + 1))
    }
  }
}
