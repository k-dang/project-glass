import { appendFileSync } from "node:fs"

export const HOST_LOG_ARG = "--log-file"

export const hostLog = ([argument, path]: ReadonlyArray<string>) => {
  if (argument !== HOST_LOG_ARG || !path) return undefined

  return (line: string) => {
    try {
      appendFileSync(path, `${line}\n`)
    } catch {
      return
    }
  }
}
