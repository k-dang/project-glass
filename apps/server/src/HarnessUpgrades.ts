import {
  AgentHarness,
  harnessDefinitions,
  type HarnessUpgrade,
  type HarnessVersion,
  type HarnessVersions,
  isOutdated,
  localPlace,
  UpgradeFailed,
  UpgradeIdle,
  UpgradeRunning,
  versionIn,
} from "@glass/contracts"
import {
  Context,
  Effect,
  FiberMap,
  Layer,
  Predicate,
  Schedule,
  Stream,
  SubscriptionRef,
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import { userInfo } from "node:os"
import { relative } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { warn } from "./diagnosticLog"
import { HarnessReleases } from "./HarnessReleases"
import { launchCommand } from "./processes"
import { ServerConfig } from "./ServerConfig"
import { SettingsStore } from "./SettingsStore"
import { Threads } from "./Threads"
import { WriteLock } from "./writeLock"

const checkLock = WriteLock.keyed("HarnessUpgrades.check")

const upgradeCommands: Record<AgentHarness, ReadonlyArray<string>> = {
  "claude-code": ["update"],
  pi: ["update", "--self"],
  codex: ["update"],
}

const isCurrent = (version: HarnessVersion) => version.installed !== null && !isOutdated(version)

const lastLine = (output: string) =>
  stripVTControlCharacters(output)
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .findLast((line) => line !== "")

export class HarnessUpgrades extends Context.Service<
  HarnessUpgrades,
  {
    readonly versions: Stream.Stream<HarnessVersions>
    readonly check: (harness: AgentHarness) => Effect.Effect<void>
    readonly upgrade: (harness: AgentHarness) => Effect.Effect<void>
  }
>()("@glass/server/HarnessUpgrades") {
  static readonly layer = Layer.effect(
    HarnessUpgrades,
    Effect.gen(function* () {
      const { homeDirectory } = yield* ServerConfig
      const isEverydayGlass = relative(userInfo().homedir, homeDirectory) === ""
      const settings = yield* SettingsStore
      const threads = yield* Threads
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const releases = yield* HarnessReleases
      const versions = yield* SubscriptionRef.make<HarnessVersions>({})
      const upgrades = yield* FiberMap.make<AgentHarness>()

      const change = (
        harness: AgentHarness,
        next: (version: HarnessVersion | undefined) => HarnessVersion | undefined,
      ) =>
        SubscriptionRef.update(versions, ({ [harness]: current, ...others }) => {
          const version = next(current)

          return version === undefined ? others : { ...others, [harness]: version }
        })

      const show = (harness: AgentHarness, upgrade: HarnessUpgrade) =>
        change(harness, (version) => version && { ...version, upgrade })

      const run = Effect.fnUntraced(function* (command: string, args: ReadonlyArray<string>) {
        const process = yield* spawner.spawn(
          launchCommand(command, args, { stdin: "ignore", extendEnv: true }),
        )

        const [output, code] = yield* Effect.all(
          [process.all.pipe(Stream.decodeText(), Stream.mkString), process.exitCode],
          { concurrency: "unbounded" },
        )

        return { output, code }
      }, Effect.scoped)

      const installedVersion = (command: string) =>
        run(command, ["--version"]).pipe(
          Effect.timeout("15 seconds"),
          Effect.map(({ output, code }) => (code === 0 ? versionIn(output) : null)),
          Effect.orElseSucceed(() => null),
        )

      const readSetting = (harness: AgentHarness) =>
        Effect.map(settings.read(), ({ harnesses }) => harnesses[harness])

      const check = (harness: AgentHarness) =>
        checkLock
          .exclusive(
            harness,
            Effect.gen(function* () {
              const { enabled, command } = yield* readSetting(harness)

              if (!enabled) {
                yield* change(harness, () => undefined)

                return
              }

              const [installed, latest] = yield* Effect.all(
                [installedVersion(command), releases.latest(harness)],
                { concurrency: "unbounded" },
              )

              yield* change(harness, (current) => {
                const version = {
                  installed,
                  latest: latest ?? current?.latest ?? null,
                  upgrade: current?.upgrade ?? UpgradeIdle.make({}),
                }

                return Predicate.isTagged(version.upgrade, "Failed") && isCurrent(version)
                  ? { ...version, upgrade: UpgradeIdle.make({}) }
                  : version
              })
            }),
          )
          .pipe(
            Effect.catch((cause) => warn("Couldn't check a harness's version", cause)),
            Effect.when(Effect.succeed(isEverydayGlass)),
            Effect.asVoid,
          )

      const checkAll = Effect.forEach(AgentHarness.literals, check, {
        concurrency: "unbounded",
        discard: true,
      })

      const problemUpgrading = Effect.fnUntraced(function* (harness: AgentHarness) {
        const { name } = harnessDefinitions[harness]

        const { output, code } = yield* readSetting(harness).pipe(
          Effect.flatMap(({ command }) => run(command, upgradeCommands[harness])),
          Effect.timeout("15 minutes"),
          Effect.catch((cause) =>
            warn(`Couldn't run ${name}'s updater`, cause).pipe(
              Effect.as({ output: "Its updater didn't finish.", code: "unknown" }),
            ),
          ),
        )

        yield* check(harness)

        const version = (yield* SubscriptionRef.get(versions))[harness]

        if (version === undefined || isCurrent(version)) return null

        yield* warn(`${name} didn't upgrade and exited with code ${code}`, output)

        return lastLine(output) ?? `${name} didn't say why.`
      })

      const upgrade = (harness: AgentHarness) =>
        show(harness, UpgradeRunning.make({})).pipe(
          Effect.andThen(problemUpgrading(harness)),
          Effect.tap(threads.refreshHarness(harness, localPlace)),
          Effect.flatMap((problem) =>
            show(
              harness,
              problem === null ? UpgradeIdle.make({}) : UpgradeFailed.make({ problem }),
            ),
          ),
          Effect.when(
            Effect.map(SubscriptionRef.get(versions), (all) => all[harness] !== undefined),
          ),
        )

      yield* checkAll.pipe(Effect.repeat(Schedule.spaced("1 hour")), Effect.forkScoped)

      yield* settings.harnessChanges.pipe(
        Stream.runForEach(() => checkAll),
        Effect.forkScoped,
      )

      return HarnessUpgrades.of({
        versions: SubscriptionRef.changes(versions),
        check,
        upgrade: (harness) =>
          FiberMap.run(upgrades, harness, upgrade(harness), { onlyIfMissing: true }).pipe(
            Effect.asVoid,
          ),
      })
    }),
  ).pipe(Layer.provide(HarnessReleases.layer))
}
