import type { AgentCommand, AgentHarness } from "@glass/contracts"
import { Cache, Duration, Effect, Exit, FileSystem, Option, type Scope } from "effect"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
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
        join(home, ".claude", "skills"),
        join(home, ".claude", "commands"),
        join(home, ".claude", "settings.json"),
        join(home, ".claude", "settings.local.json"),
        join(folder, ".claude", "skills"),
        join(folder, ".claude", "commands"),
        join(folder, ".claude", "settings.json"),
        join(folder, ".claude", "settings.local.json"),
        join(folder, ".mcp.json"),
      ]
    case "codex":
      return [
        join(codexHome(home), "skills"),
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

const stamp = (fs: FileSystem.FileSystem, path: string, seen: Set<string>): Effect.Effect<string> =>
  Effect.gen(function* () {
    const real = yield* fs.realPath(path).pipe(Effect.option)

    if (Option.isNone(real) || seen.has(real.value)) return `${path}:missing`

    seen.add(real.value)

    const info = yield* fs.stat(real.value).pipe(Effect.option)

    if (Option.isNone(info)) return `${path}:missing`

    const modified = Option.match(info.value.mtime, {
      onNone: () => "0",
      onSome: (mtime) => String(mtime.getTime()),
    })

    if (info.value.type !== "Directory")
      return `${path}:${info.value.type}:${modified}:${info.value.size}`

    const entries = yield* fs.readDirectory(real.value).pipe(Effect.orElseSucceed(() => []))

    const nested = yield* Effect.forEach(
      entries.toSorted((a, b) => a.localeCompare(b)),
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

    const stamps = yield* Effect.forEach(
      sourcesOf(harness, folder, home, ancestors),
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
