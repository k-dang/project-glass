import type { AgentCommand, AgentHarness } from "@glass/contracts"
import { Cache, Duration, Effect, Exit, FileSystem, Option, Schema, type Scope } from "effect"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, parse } from "node:path"
import { fileURLToPath } from "node:url"
import type { HarnessAdapter } from "./adapter"
import { withoutLinksOnDevice } from "./FolderFiles"
import type { HostThreadError, SkillSource } from "./protocol"
import type { WrittenSkills } from "./sentSkills"

const CAPACITY = 32

const MAX_FINGERPRINT_ENTRIES = 10_000

const MAX_SETTINGS_BYTES = 100_000

const READS_AT_ONCE = 16

type Unfingerprintable = "outside" | "too-large"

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
): Effect.Effect<ReadonlyArray<string>, Unfingerprintable> =>
  Effect.gen(function* () {
    const folders: Array<string> = []
    let current = folder

    for (;;) {
      folders.push(current)

      const git = yield* withoutLinksOnDevice(fs, join(current, ".git"))

      if (yield* fs.exists(git).pipe(Effect.orElseSucceed(() => false))) return folders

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

  const { root } = parse(value)
  const rest = value.slice(root.length)
  const glob = rest.search(/[*?[]/)

  if (glob >= 0) {
    const before = rest.slice(0, glob)
    const slash = Math.max(before.lastIndexOf("/"), before.lastIndexOf("\\"))
    value = root + before.slice(0, Math.max(slash, 0)) || base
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

const settingsText = (
  fs: FileSystem.FileSystem,
  path: string,
): Effect.Effect<string, Unfingerprintable> =>
  Effect.gen(function* () {
    const file = yield* withoutLinksOnDevice(fs, path)
    const info = yield* fs.stat(file).pipe(Effect.option)

    if (Option.isNone(info) || info.value.type !== "File") return ""

    if (info.value.size > MAX_SETTINGS_BYTES) return yield* Effect.fail("too-large" as const)

    return yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""))
  })

const packageResourcePaths = (
  fs: FileSystem.FileSystem,
  root: string,
  home: string,
): Effect.Effect<ReadonlyArray<string>, Unfingerprintable> =>
  Effect.gen(function* () {
    const text = yield* settingsText(fs, join(root, "package.json"))
    const manifest = Option.getOrUndefined(decodeManifest(text))
    const paths = [root]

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

const packageRoot = (
  source: string,
  file: { readonly base: string; readonly npmRoot: string; readonly gitRoot: string },
  home: string,
): string | undefined =>
  source.startsWith("npm:")
    ? join(file.npmRoot, "node_modules", npmPackageName(source.slice("npm:".length).trim()))
    : (gitInstallPath(source, file.gitRoot) ?? configuredPath(source, file.base, home))

const configuredPiSources = (
  fs: FileSystem.FileSystem,
  folder: string,
  home: string,
  ancestors: ReadonlyArray<string>,
): Effect.Effect<ReadonlySet<string>, Unfingerprintable> =>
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

    const paths = new Set<string>()
    const packageRoots = new Set<string>()

    for (const file of settings) {
      const text = yield* settingsText(fs, file.path)
      const parsed = Option.getOrUndefined(decodeSettings(text))

      if (parsed === undefined) continue

      for (const entry of [
        ...(parsed.extensions ?? []),
        ...(parsed.skills ?? []),
        ...(parsed.prompts ?? []),
      ]) {
        const resolved = configuredPath(entry, file.base, home)

        if (resolved !== undefined) paths.add(resolved)
      }

      for (const entry of parsed.packages ?? []) {
        const source = Schema.is(Schema.String)(entry) ? entry : entry.source
        const root = packageRoot(source, file, home)

        if (root === undefined || packageRoots.has(root)) continue

        packageRoots.add(root)

        for (const path of yield* packageResourcePaths(fs, root, home)) paths.add(path)

        if (paths.size > MAX_FINGERPRINT_ENTRIES) return yield* Effect.fail("too-large" as const)
      }
    }

    return paths
  })

const stampsUnder = (
  fs: FileSystem.FileSystem,
  sources: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>, Unfingerprintable> =>
  Effect.gen(function* () {
    const stamps: Array<string> = []
    const visited = new Set<string>()
    let found = 0

    const listed = (paths: ReadonlyArray<string>) => {
      found += paths.length

      return found > MAX_FINGERPRINT_ENTRIES
        ? Effect.fail("too-large" as const)
        : Effect.succeed(paths)
    }

    const visit = (path: string): Effect.Effect<ReadonlyArray<string>, Unfingerprintable> =>
      Effect.gen(function* () {
        // WARNING: only a visited parent is known to be free of links, and lstat follows links in a parent.
        const plain = visited.has(dirname(path))
          ? Option.filter(
              yield* Effect.option(fs.lstat(path)),
              ({ type }) => type !== "SymbolicLink",
            )
          : Option.none()

        const real = Option.isSome(plain) ? path : yield* withoutLinksOnDevice(fs, path)

        if (real !== path) stamps.push(`${path}:link:${real}`)

        if (visited.has(real)) return []

        visited.add(real)

        const info = Option.isSome(plain) ? plain : yield* Effect.option(fs.stat(real))

        if (Option.isNone(info)) {
          stamps.push(`${real}:missing`)

          return []
        }

        const { type, mtime, size } = info.value
        const modified = Option.match(mtime, { onNone: () => 0, onSome: (time) => time.getTime() })

        if (type !== "Directory") {
          stamps.push(`${real}:${type}:${modified}:${size}`)

          return []
        }

        stamps.push(`${real}:Directory:${modified}`)

        const entries = yield* fs.readDirectory(real).pipe(Effect.orElseSucceed(() => []))

        return yield* listed(
          entries.filter((entry) => entry !== "node_modules").map((entry) => join(real, entry)),
        )
      })

    let next = yield* listed(sources)

    while (next.length > 0)
      next = (yield* Effect.forEach(next, visit, { concurrency: READS_AT_ONCE })).flat()

    return stamps.toSorted()
  })

export const commandFingerprint = (
  harness: AgentHarness,
  folder: string,
  home: string = homedir(),
): Effect.Effect<string | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const ancestors = yield* folderAndAncestors(fs, folder)

    const configured =
      harness === "pi" ? yield* configuredPiSources(fs, folder, home, ancestors) : []

    const stamps = yield* stampsUnder(fs, [
      ...sourcesOf(harness, folder, home, ancestors),
      ...configured,
    ])

    return createHash("sha256").update(stamps.join("\n")).digest("hex")
  }).pipe(Effect.orElseSucceed(() => undefined))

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

const listFresh = ({ write, adapter, folder, skills }: FreshListing) =>
  write(folder, skills).pipe(
    Effect.flatMap((paths) => adapter.commands(folder, paths)),
    Effect.scoped,
  )

export const cachedFreshCommands = (write: FreshListing["write"], home: string = homedir()) =>
  Effect.gen(function* () {
    const pending = new Map<string, { listing: FreshListing; waiters: number }>()
    const adapters = new Map<AgentHarness, HarnessAdapter>()
    const generations = new Map<AgentHarness, number>()

    const cache = yield* Cache.makeWith(
      (key: string) =>
        Effect.suspend(() => {
          const listing = pending.get(key)?.listing

          return listing === undefined
            ? Effect.die(`No command listing is waiting for cache key ${key}`)
            : listFresh(listing)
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

        const fresh = { ...listing, adapter, write }

        if (fingerprint === undefined) return yield* listFresh(fresh)

        const key = [
          listing.harness,
          listing.folder,
          skillsHash(listing.skills),
          fingerprint,
          String(generationOf(listing.harness, adapter)),
        ].join("\0")

        const held = pending.get(key)

        if (held === undefined) pending.set(key, { listing: fresh, waiters: 1 })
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
