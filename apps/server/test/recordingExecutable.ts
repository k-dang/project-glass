import { accessSync, constants, statSync } from "node:fs"
import { delimiter, isAbsolute, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { sdkExecutable } from "../src/processes"

const root = fileURLToPath(new URL("../../..", import.meta.url))

const isWorkspaceBin = (path: string) => {
  const fromRoot = relative(root, process.platform === "win32" ? path.toLowerCase() : path)

  return (
    !isAbsolute(fromRoot) &&
    !fromRoot.startsWith(`..${sep}`) &&
    /(^|[/\\])node_modules[/\\]\.bin$/.test(fromRoot)
  )
}

const executable = (path: string) => {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, /\.[cm]?js$/i.test(path) ? constants.R_OK : constants.X_OK)

    return true
  } catch {
    return false
  }
}

const findProgram = (command: string, path: string) => {
  if (/[\\/]/.test(command)) return sdkExecutable(resolve(command))

  const folders = path
    .split(delimiter)
    .map((entry) => entry.replace(/^"(.*)"$/, "$1"))
    .filter((entry) => entry !== "" && !isWorkspaceBin(entry))

  return process.platform === "win32"
    ? sdkExecutable(command, {
        platform: process.platform,
        env: { ...process.env, PATH: folders.join(delimiter) },
      })
    : folders.map((folder) => resolve(folder, command)).find(executable)
}

export const recordingExecutable = (command: string, path = process.env["PATH"] ?? "") => {
  const program = findProgram(command, path)

  if (program === undefined || !executable(program))
    throw new Error(
      `Could not find ${command} outside the workspace bins. Set GLASS_CLAUDE_COMMAND or GLASS_PI_COMMAND to an executable path.`,
    )

  if (/\.(cmd|bat)$/i.test(program))
    throw new Error(
      `Could not resolve the wrapper ${program}. Point the command at its .exe or JavaScript target.`,
    )

  return program
}
