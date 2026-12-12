import {
  type AgentHarness,
  type AgentModels,
  HarnessChecking,
  type HarnessStatus,
  type HarnessStatuses,
  HarnessUnusable,
  HarnessUsable,
} from "@glass/contracts"
import { Effect, FiberMap, Option, Predicate, Stream, SubscriptionRef } from "effect"

export const harnessProbes = Effect.fnUntraced(function* (starting: HarnessStatuses) {
  const statuses = yield* SubscriptionRef.make(starting)
  const probes = yield* FiberMap.make<AgentHarness>()

  const show = (harness: AgentHarness, status: HarnessStatus) =>
    SubscriptionRef.update(statuses, (all) => ({ ...all, [harness]: status }))

  return {
    statuses: SubscriptionRef.changes(statuses),
    set: (harness: AgentHarness, status: HarnessStatus) =>
      FiberMap.remove(probes, harness).pipe(Effect.andThen(show(harness, status))),
    probe: <E extends { readonly message: string }>(
      harness: AgentHarness,
      listing: Effect.Effect<AgentModels, E>,
    ) =>
      show(harness, HarnessChecking.make({})).pipe(
        Effect.andThen(
          FiberMap.run(
            probes,
            harness,
            listing.pipe(
              Effect.match({
                onSuccess: (models) => HarnessUsable.make({ models }),
                onFailure: ({ message }) => HarnessUnusable.make({ problem: message }),
              }),
              Effect.flatMap((status) => show(harness, status)),
            ),
          ),
        ),
        Effect.asVoid,
      ),
  }
})

export const settled = <E, R>(statuses: Stream.Stream<HarnessStatuses, E, R>) =>
  statuses.pipe(
    Stream.filter((all) => !Object.values(all).some(Predicate.isTagged("Checking"))),
    Stream.runHead,
    Effect.map(Option.getOrElse((): HarnessStatuses => ({}))),
  )
