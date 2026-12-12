import {
  AgentHarness,
  HarnessChecking,
  HarnessOff,
  type HarnessSettings,
  type HarnessStatus,
  type HarnessStatuses,
  HarnessUnusable,
  HarnessUsable,
  turnedOff,
} from "@glass/contracts"
import { Context, Effect, FiberMap, Layer, Semaphore, type Stream, SubscriptionRef } from "effect"
import type { Harnesses } from "./HostThreads"
import { HostThreadError } from "./protocol"

export type MakeHarnesses = (settings: HarnessSettings) => Effect.Effect<Harnesses>

const unprobed = (settings: HarnessSettings): HarnessStatuses =>
  AgentHarness.literals.map((harness) =>
    settings[harness].enabled ? HarnessChecking.make({ harness }) : HarnessOff.make({ harness }),
  )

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
        const probes = yield* FiberMap.make<AgentHarness>()
        const statuses = yield* SubscriptionRef.make(unprobed(starting))
        let settings = starting
        let adapters = yield* make(starting)

        const show = (status: HarnessStatus) =>
          SubscriptionRef.update(statuses, (all) =>
            all.map((shown) => (shown.harness === status.harness ? status : shown)),
          )

        const probe = (harness: AgentHarness) =>
          FiberMap.remove(probes, harness).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                if (!settings[harness].enabled) return show(HarnessOff.make({ harness }))

                const listing = adapters[harness].models.pipe(
                  Effect.match({
                    onSuccess: (models) => HarnessUsable.make({ harness, models }),
                    onFailure: ({ message }) => HarnessUnusable.make({ harness, problem: message }),
                  }),
                  Effect.flatMap(show),
                )

                return show(HarnessChecking.make({ harness })).pipe(
                  Effect.andThen(FiberMap.run(probes, harness, listing)),
                )
              }),
            ),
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
                adapters = yield* make(next)
                settings = next
                yield* Effect.forEach(AgentHarness.literals, probe, {
                  concurrency: 1,
                  discard: true,
                })
              }),
            ),
          recheck: (harness) => lock.withPermit(probe(harness)),
          statuses: SubscriptionRef.changes(statuses),
        })
      }),
    )
}
