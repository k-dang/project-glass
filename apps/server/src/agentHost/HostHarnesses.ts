import {
  AgentHarness,
  HarnessChecking,
  HarnessOff,
  HarnessSetting,
  type HarnessSettings,
  type HarnessStatuses,
  harnessStatuses,
  turnedOff,
} from "@glass/contracts"
import { Context, Effect, Layer, Schema, type Stream } from "effect"
import { harnessProbes } from "../harnessStatus"
import { WriteLock } from "../writeLock"
import type { Harnesses } from "./HostThreads"
import { type HarnessesProbed, HostThreadError } from "./protocol"

export type MakeHarnesses = (settings: HarnessSettings) => Effect.Effect<Harnesses>

const sameSetting = Schema.toEquivalence(HarnessSetting)

const harnessLock = WriteLock.keyed("HostHarnesses.harnesses")

const harnessKey = "harnesses"

const holdingHarnesses = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(harnessLock.held, effect)

export class HostHarnesses extends Context.Service<
  HostHarnesses,
  {
    readonly adapter: <H extends AgentHarness>(
      harness: H,
    ) => Effect.Effect<Harnesses[H], HostThreadError>
    readonly configure: (settings: HarnessSettings, probe: HarnessesProbed) => Effect.Effect<void>
    readonly recheck: (harness: AgentHarness) => Effect.Effect<void>
    readonly statuses: Stream.Stream<HarnessStatuses>
  }
>()("@glass/server/agentHost/HostHarnesses") {
  static readonly make = (make: MakeHarnesses, starting: HarnessSettings) =>
    Layer.effect(
      HostHarnesses,
      Effect.gen(function* () {
        const probes = yield* harnessProbes(
          harnessStatuses(AgentHarness.literals, (harness) =>
            starting[harness].enabled ? HarnessChecking.make({}) : HarnessOff.make({}),
          ),
        )

        let settings = starting
        let adapters = yield* make(starting)

        const probe = (harness: AgentHarness) =>
          Effect.suspend(() =>
            settings[harness].enabled
              ? probes.probe(harness, adapters[harness].models)
              : probes.set(harness, HarnessOff.make({})),
          )

        return HostHarnesses.of({
          adapter: (harness) =>
            Effect.suspend(() =>
              settings[harness].enabled
                ? Effect.succeed(adapters[harness])
                : Effect.fail(new HostThreadError({ message: turnedOff(harness) })),
            ),
          configure: (next, probed) =>
            harnessLock
              .step(harnessKey, {
                check: Effect.gen(function* () {
                  const stale = AgentHarness.literals.filter(
                    (harness) => probed === "all" || !sameSetting(settings[harness], next[harness]),
                  )

                  return { stale, made: stale.length === 0 ? null : yield* make(next) }
                }),
                save: (change) => holdingHarnesses(Effect.succeed(change)),
                apply: ({ stale, made }) =>
                  holdingHarnesses(
                    Effect.sync(() => {
                      if (made !== null) {
                        adapters = made
                        settings = next
                      }

                      return stale
                    }),
                  ),
                after: (stale) => Effect.forEach(stale, probe, { concurrency: 1, discard: true }),
              })
              .pipe(Effect.asVoid),
          recheck: (harness) => harnessLock.exclusive(harnessKey, probe(harness)),
          statuses: probes.statuses,
        })
      }),
    )
}
