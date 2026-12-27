import { ChildProcess } from "effect/process"
import { readFileSync, statSync } from "node:fs"
import { dirname, extname, join, resolve as absolute } from "node:path"
import { fileURLToPath } from "node:url"

const thisHost = { platform: globalThis.process.platform, env: globalThis.process.env }

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false

const isScript = (path: string) => /\.(cmd|bat)$/i.test(path)

const search = (command: string, host: typeof thisHost) => {
  const extensions = (host.env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
  const names = extname(command) === "" ? extensions.map((ext) => command + ext) : [command]

  const folders = /[\\/]/.test(command)
    ? [""]
    : (host.env["PATH"] ?? "")
        .split(";")
        .map((folder) => folder.replace(/^"(.*)"$/, "$1"))
        .filter(Boolean)

  const found = folders.flatMap((folder) => names.map((name) => join(folder, name))).find(isFile)

  return found === undefined ? undefined : absolute(found)
}

const executablePaths = new Map<string, string>()

const resolve = (command: string, host: typeof thisHost) => {
  if (host.platform !== "win32") return command

  const key = [command, host.env["PATH"], host.env["PATHEXT"]].join("\0")
  const known = executablePaths.get(key)

  if (known !== undefined && isFile(known)) return known

  const path = search(command, host)

  if (path === undefined) {
    executablePaths.delete(key)

    return absolute(dirname(globalThis.process.execPath), command)
  }

  executablePaths.set(key, path)

  return path
}

const metacharacters = /([()\][%!^"`<>&|;, *?])/g

const quoteArgument = (argument: string) =>
  `"${argument.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`

const escapeCmd = (text: string) => text.replace(metacharacters, "^$1")

const escapeShimArgument = (argument: string) => escapeCmd(escapeCmd(quoteArgument(argument)))

export const argumentLength = (command: string, argument: string, host = thisHost) =>
  host.platform !== "win32"
    ? argument.length
    : (isScript(resolve(command, host)) ? escapeShimArgument(argument) : quoteArgument(argument))
        .length

export const nodeEntry = (script: string, args: ReadonlyArray<string> = []) => ({
  command: globalThis.process.execPath,
  args: [script, ...args],
  env: { ELECTRON_RUN_AS_NODE: "1" },
})

// WARNING: without this, cmd.exe runs a `node` from the working folder, which can be a PR's checkout, for a shim's bare `node`.
const withoutFolderLookup = (
  options: ChildProcess.CommandOptions,
): ChildProcess.CommandOptions => ({
  ...options,
  env: { ...options.env, NoDefaultCurrentDirectoryInExePath: "1" },
  extendEnv: options.env === undefined || options.extendEnv === true,
})

export const launchCommand = (
  command: string,
  args: ReadonlyArray<string>,
  given: ChildProcess.CommandOptions = {},
  host = thisHost,
) => {
  const options = host.platform === "win32" ? withoutFolderLookup(given) : given

  if (/\.[cm]?js$/i.test(command)) {
    const entry = nodeEntry(command, args)

    return ChildProcess.make(entry.command, entry.args, {
      ...options,
      env: { ...entry.env, ...options.env },
    })
  }

  const resolved = resolve(command, host)

  if (!isScript(resolved)) return ChildProcess.make(resolved, args, options)

  if (args.some((argument) => /[\r\n]/.test(argument)))
    throw new Error(`cmd.exe ends ${resolved}'s command line at a line break in an argument`)

  const line = [escapeCmd(resolved), ...args.map(escapeShimArgument)].join(" ")

  return ChildProcess.make(line, [], { ...options, shell: true })
}

export const sdkExecutable = (command: string, host = thisHost) => {
  const resolved = resolve(command, host)

  if (!isScript(resolved)) return resolved

  const target = /"%(?:dp0%\\|~dp0)([^"]+)"\s+%\*/.exec(readFileSync(resolved, "utf8"))?.[1]

  return target === undefined ? resolved : join(dirname(resolved), target)
}

export const bundledEntry = (name: string, callerUrl: string) =>
  fileURLToPath(
    new URL(callerUrl.endsWith(".ts") ? `../dist-test/${name}.mjs` : `./${name}.mjs`, callerUrl),
  )
