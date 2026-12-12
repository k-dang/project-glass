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
import { Context, Effect, Layer, Schema, Semaphore, type Stream } from "effect"
import { harnessProbes } from "../harnessStatus"
import type { Harnesses } from "./HostThreads"
import { HostThreadError } from "./protocol"

export type MakeHarnesses = (settings: HarnessSettings) => Effect.Effect<Harnesses>

const sameSetting = Schema.toEquivalence(HarnessSetting)

export class HostHarnesses extends Context.Service<
  HostHarnesses,
  {
    readonly adapter: <H extends AgentHarness>(
      harness: H,
    ) => Effect.Effect<Harnesses[H], HostThreadError>
    readonly configure: (settings: HarnessSettings) => Effect.Effect<void>
    readonly recheck: (harness: AgentHarness) => Effect.Effect<void>
    readonly statuses: Stream.Stream<HarnessStatuses>
  }
>()("@glass/server/agentHost/HostHarnesses") {
  static readonly make = (make: MakeHarnesses, starting: HarnessSettings) =>
    Layer.effect(
      HostHarnesses,
      Effect.gen(function* () {
        const lock = yield* Semaphore.make(1)

        const probes = yield* harnessProbes(
          harnessStatuses(AgentHarness.literals, (harness) =>
            starting[harness].enabled ? HarnessChecking.make({}) : HarnessOff.make({}),
          ),
        )

        let settings = starting
        let adapters = yield* make(starting)
        let configured = false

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
          configure: (next) =>
            lock.withPermit(
              Effect.gen(function* () {
                const changed = AgentHarness.literals.filter(
                  (harness) => !configured || !sameSetting(settings[harness], next[harness]),
                )

                if (changed.length === 0) return

                adapters = yield* make(next)
                settings = next
                configured = true
                yield* Effect.forEach(changed, probe, { concurrency: 1, discard: true })
              }),
            ),
          recheck: (harness) => lock.withPermit(probe(harness)),
          statuses: probes.statuses,
        })
      }),
    )
}
