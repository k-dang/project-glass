import type { AgentCommand, AgentHarness } from "@glass/contracts"
import { Cache, Duration, Effect, Exit, FileSystem, Option, Schema, type Scope } from "effect"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { HarnessAdapter } from "./adapter"
import type { HostThreadError, SkillSource } from "./protocol"
import type { WrittenSkills } from "./sentSkills"

const CAPACITY = 32

export const skillsHash = (skills: ReadonlyArray<SkillSource>) => {
  const hash = createHash("sha256")

  for (const source of skills) {
    hash.update(source.name)
    hash.update("\0")

    for (const skill of source.skills) {
      hash.update(skill.name)
      hash.update("\0")

      for (const file of skill.files) {
        hash.update(file.path)
        hash.update("\0")
        hash.update(file.executable ? "1" : "0")
        hash.update(file.contents)
        hash.update("\0")
      }
    }
  }

  return hash.digest("hex")
}

const piAgentDir = (home: string) =>
  process.env["PI_CODING_AGENT_DIR"] ?? join(home, ".pi", "agent")

const codexHome = (home: string) => process.env["CODEX_HOME"] ?? join(home, ".codex")

const claudeConfigDir = (home: string) => process.env["CLAUDE_CONFIG_DIR"] ?? join(home, ".claude")

const folderAndAncestors = (
  fs: FileSystem.FileSystem,
  folder: string,
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function* () {
    const folders: Array<string> = []
    let current = folder

    for (;;) {
      folders.push(current)

      if (yield* fs.exists(join(current, ".git")).pipe(Effect.orElseSucceed(() => false)))
        return folders

      const parent = dirname(current)

      if (parent === current) return folders

      current = parent
    }
  })

const sourcesOf = (
  harness: AgentHarness,
  folder: string,
  home: string,
  ancestors: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  switch (harness) {
    case "pi":
      return [
        join(piAgentDir(home), "skills"),
        join(piAgentDir(home), "prompts"),
        join(piAgentDir(home), "extensions"),
        join(piAgentDir(home), "settings.json"),
        join(home, ".pi", "skills"),
        join(home, ".agents", "skills"),
        join(home, ".claude", "skills"),
        join(home, ".codex", "skills"),
        ...ancestors.flatMap((dir) => [
          join(dir, ".pi", "skills"),
          join(dir, ".pi", "prompts"),
          join(dir, ".pi", "extensions"),
          join(dir, ".pi", "settings.json"),
          join(dir, ".agents", "skills"),
        ]),
      ]
    case "claude-code":
      return [
        join(claudeConfigDir(home), "skills"),
        join(claudeConfigDir(home), "commands"),
        join(claudeConfigDir(home), "settings.json"),
        join(claudeConfigDir(home), "settings.local.json"),
        join(claudeConfigDir(home), "plugins", "installed_plugins.json"),
        join(folder, ".claude", "skills"),
        join(folder, ".claude", "commands"),
        join(folder, ".claude", "settings.json"),
        join(folder, ".claude", "settings.local.json"),
      ]
    case "codex":
      return [
        join(codexHome(home), "skills"),
        join(codexHome(home), "config.toml"),
        join(home, ".agents", "skills"),
        join(folder, ".codex", "skills"),
        ...ancestors.map((dir) => join(dir, ".agents", "skills")),
      ]
    default: {
      const exhaustive: never = harness

      return exhaustive
    }
  }
}

const PiSettings = Schema.Struct({
  extensions: Schema.optional(Schema.Array(Schema.String)),
  skills: Schema.optional(Schema.Array(Schema.String)),
  prompts: Schema.optional(Schema.Array(Schema.String)),
  packages: Schema.optional(
    Schema.Array(Schema.Union([Schema.String, Schema.Struct({ source: Schema.String })])),
  ),
})

const PiManifestFile = Schema.Struct({
  pi: Schema.optional(
    Schema.Struct({
      extensions: Schema.optional(Schema.Array(Schema.String)),
      skills: Schema.optional(Schema.Array(Schema.String)),
      prompts: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
})

const decodeSettings = Schema.decodeUnknownOption(Schema.fromJsonString(PiSettings))

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(PiManifestFile))

const configuredPath = (entry: string, base: string, home: string): string | undefined => {
  let value = entry.trim()

  if (value.startsWith("!") || value.startsWith("+") || value.startsWith("-"))
    value = value.slice(1).trim()

  if (value === "" || value.startsWith("builtin:")) return undefined

  const glob = value.search(/[*?[]/)

  if (glob >= 0) {
    const before = value.slice(0, glob)
    const slash = Math.max(before.lastIndexOf("/"), before.lastIndexOf("\\"))
    value = slash < 0 ? base : before.slice(0, slash) || "/"
  }

  if (value === "~") value = home
  else if (value.startsWith("~/") || value.startsWith("~\\")) value = join(home, value.slice(2))

  if (value.startsWith("file://")) {
    try {
      value = fileURLToPath(value)
    } catch {
      return undefined
    }
  }

  return isAbsolute(value) ? value : join(base, value)
}

const npmPackageName = (spec: string) => {
  const match = spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/)

  return match?.[1] ?? spec
}

const gitInstallPath = (source: string, gitRoot: string): string | undefined => {
  let value = source.trim()

  if (value.startsWith("git:")) value = value.slice(4).trim()
  else if (value.startsWith("github:")) value = `github.com/${value.slice("github:".length).trim()}`
  else if (!/^(https?|ssh|git):\/\//i.test(value) && !value.startsWith("git@")) return undefined

  const withoutRef = value.replace(/@[^/@]+$/, "")
  let host = ""
  let path = ""

  const scp = withoutRef.match(/^git@([^:]+):(.+)$/)

  if (scp !== null) {
    host = scp[1] ?? ""
    path = scp[2] ?? ""
  } else if (/^(https?|ssh|git):\/\//i.test(withoutRef)) {
    try {
      const parsed = new URL(withoutRef)
      host = parsed.hostname
      path = parsed.pathname.replace(/^\/+/, "")
    } catch {
      return undefined
    }
  } else {
    const slash = withoutRef.indexOf("/")

    if (slash < 0) return undefined

    host = withoutRef.slice(0, slash)
    path = withoutRef.slice(slash + 1)
  }

  path = path.replace(/\.git$/, "").replace(/^\/+/, "")

  if (host === "" || path.split("/").length < 2) return undefined

  return join(gitRoot, host, path)
}

const packageResourcePaths = (
  fs: FileSystem.FileSystem,
  root: string,
  home: string,
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function* () {
    const info = yield* fs.stat(root).pipe(Effect.option)

    if (Option.isNone(info) || info.value.type !== "Directory") return [root]

    const paths = [root]

    const manifest = yield* fs.readFileString(join(root, "package.json")).pipe(
      Effect.map((text) => Option.getOrUndefined(decodeManifest(text))),
      Effect.orElseSucceed(() => undefined),
    )

    for (const entry of [
      ...(manifest?.pi?.extensions ?? []),
      ...(manifest?.pi?.skills ?? []),
      ...(manifest?.pi?.prompts ?? []),
    ]) {
      const resolved = configuredPath(entry, root, home)

      if (resolved !== undefined) paths.push(resolved)
    }

    return paths
  })

const configuredPiSources = (
  fs: FileSystem.FileSystem,
  folder: string,
  home: string,
  ancestors: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function* () {
    const agentDir = piAgentDir(home)

    const settings = [
      {
        path: join(agentDir, "settings.json"),
        base: agentDir,
        npmRoot: join(agentDir, "npm"),
        gitRoot: join(agentDir, "git"),
      },
      ...ancestors.map((dir) => ({
        path: join(dir, ".pi", "settings.json"),
        base: join(dir, ".pi"),
        npmRoot: join(folder, ".pi", "npm"),
        gitRoot: join(folder, ".pi", "git"),
      })),
    ]

    const paths: Array<string> = []

    for (const file of settings) {
      const parsed = yield* fs.readFileString(file.path).pipe(
        Effect.map((text) => Option.getOrUndefined(decodeSettings(text))),
        Effect.orElseSucceed(() => undefined),
      )

      if (parsed === undefined) continue

      for (const entry of [
        ...(parsed.extensions ?? []),
        ...(parsed.skills ?? []),
        ...(parsed.prompts ?? []),
      ]) {
        const resolved = configuredPath(entry, file.base, home)

        if (resolved !== undefined) paths.push(resolved)
      }

      for (const entry of parsed.packages ?? []) {
        const source = Schema.is(Schema.String)(entry) ? entry : entry.source

        if (source.startsWith("npm:")) {
          paths.push(
            ...(yield* packageResourcePaths(
              fs,
              join(
                file.npmRoot,
                "node_modules",
                npmPackageName(source.slice("npm:".length).trim()),
              ),
              home,
            )),
          )
          continue
        }

        const gitPath = gitInstallPath(source, file.gitRoot)

        if (gitPath !== undefined) {
          paths.push(...(yield* packageResourcePaths(fs, gitPath, home)))
          continue
        }

        const local = configuredPath(source, file.base, home)

        if (local !== undefined) paths.push(...(yield* packageResourcePaths(fs, local, home)))
      }
    }

    return paths
  })

const stamp = (fs: FileSystem.FileSystem, path: string, seen: Set<string>): Effect.Effect<string> =>
  Effect.gen(function* () {
    const info = yield* fs.stat(path).pipe(Effect.option)

    if (Option.isNone(info)) return `${path}:missing`

    const modified = Option.match(info.value.mtime, {
      onNone: () => "0",
      onSome: (mtime) => String(mtime.getTime()),
    })

    if (info.value.type !== "Directory")
      return `${path}:${info.value.type}:${modified}:${info.value.size}`

    const real = yield* fs.realPath(path).pipe(Effect.option)

    if (Option.isNone(real) || seen.has(real.value)) return `${path}:missing`

    seen.add(real.value)

    const entries = yield* fs.readDirectory(real.value).pipe(Effect.orElseSucceed(() => []))

    const nested = yield* Effect.forEach(
      entries.filter((entry) => entry !== "node_modules").toSorted((a, b) => a.localeCompare(b)),
      (entry) => stamp(fs, join(real.value, entry), seen),
      { concurrency: "unbounded" },
    )

    return `${path}:Directory:${modified}:${nested.join(",")}`
  })

export const commandFingerprint = (
  harness: AgentHarness,
  folder: string,
  home: string = homedir(),
): Effect.Effect<string, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const ancestors = yield* folderAndAncestors(fs, folder)

    const configured =
      harness === "pi" ? yield* configuredPiSources(fs, folder, home, ancestors) : []

    const stamps = yield* Effect.forEach(
      [...sourcesOf(harness, folder, home, ancestors), ...configured],
      (path) => stamp(fs, path, new Set()),
      { concurrency: "unbounded" },
    )

    return createHash("sha256").update(stamps.join("\n")).digest("hex")
  })

interface FreshListing {
  readonly harness: AgentHarness
  readonly folder: string
  readonly skills: ReadonlyArray<SkillSource>
  readonly adapter: HarnessAdapter
  readonly write: (
    folder: string,
    skills: ReadonlyArray<SkillSource>,
  ) => Effect.Effect<ReadonlyArray<WrittenSkills>, HostThreadError, Scope.Scope>
}

export const cachedFreshCommands = (write: FreshListing["write"], home: string = homedir()) =>
  Effect.gen(function* () {
    const pending = new Map<string, { listing: FreshListing; waiters: number }>()
    const adapters = new Map<AgentHarness, HarnessAdapter>()
    const generations = new Map<AgentHarness, number>()

    const cache = yield* Cache.makeWith(
      (key: string) =>
        Effect.suspend(() => {
          const listing = pending.get(key)?.listing

          if (listing === undefined)
            return Effect.die(`No command listing is waiting for cache key ${key}`)

          return listing.write(listing.folder, listing.skills).pipe(
            Effect.flatMap((paths) => listing.adapter.commands(listing.folder, paths)),
            Effect.scoped,
          )
        }),
      {
        capacity: CAPACITY,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      },
    )

    const generationOf = (harness: AgentHarness, adapter: HarnessAdapter) => {
      if (adapters.get(harness) !== adapter) {
        adapters.set(harness, adapter)
        generations.set(harness, (generations.get(harness) ?? 0) + 1)
      }

      return generations.get(harness) ?? 0
    }

    return (
      adapter: HarnessAdapter,
      listing: {
        readonly harness: AgentHarness
        readonly folder: string
        readonly skills: ReadonlyArray<SkillSource>
      },
    ): Effect.Effect<ReadonlyArray<AgentCommand>, HostThreadError, FileSystem.FileSystem> =>
      Effect.gen(function* () {
        const fingerprint = yield* commandFingerprint(listing.harness, listing.folder, home)

        const key = [
          listing.harness,
          listing.folder,
          skillsHash(listing.skills),
          fingerprint,
          String(generationOf(listing.harness, adapter)),
        ].join("\0")

        const held = pending.get(key)

        if (held === undefined)
          pending.set(key, { listing: { ...listing, adapter, write }, waiters: 1 })
        else held.waiters += 1

        return yield* Cache.get(cache, key).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              const current = pending.get(key)

              if (current === undefined) return

              current.waiters -= 1

              if (current.waiters === 0) pending.delete(key)
            }),
          ),
        )
      })
  })
