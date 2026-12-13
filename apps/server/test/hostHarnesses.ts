import { defaultHarnessSettings, type HarnessStatuses } from "@glass/contracts"
import { Effect, Option, Predicate, Stream } from "effect"
import { HostHarnesses } from "../src/agentHost/HostHarnesses"
import type { Harnesses } from "../src/agentHost/HostThreads"

export const settled = <E, R>(statuses: Stream.Stream<HarnessStatuses, E, R>) =>
  statuses.pipe(
    Stream.filter((all) => !Object.values(all).some(Predicate.isTagged("Checking"))),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  )

export const shown = (statuses: HarnessStatuses) =>
  Object.entries(statuses).map(
    ([harness, status]) =>
      `${harness}: ${Predicate.isTagged(status, "Unusable") ? status.problem : status._tag}`,
  )

export const fixedHarnesses = (adapters: Harnesses) =>
  HostHarnesses.make(() => Effect.succeed(adapters), defaultHarnessSettings)
