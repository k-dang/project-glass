import { defaultHarnessSettings, type HarnessStatuses } from "@glass/contracts"
import { Effect, Predicate, type Stream } from "effect"
import { HostHarnesses } from "../src/agentHost/HostHarnesses"
import type { Harnesses } from "../src/agentHost/HostThreads"
import { until } from "./until.ts"

export const settled = <E, R>(statuses: Stream.Stream<HarnessStatuses, E, R>) =>
  until(statuses, (all) => !Object.values(all).some(Predicate.isTagged("Checking")))

export const shown = (statuses: HarnessStatuses) =>
  Object.entries(statuses).map(
    ([harness, status]) =>
      `${harness}: ${Predicate.isTagged(status, "Unusable") ? status.problem : status._tag}`,
  )

export const fixedHarnesses = (adapters: Harnesses) =>
  HostHarnesses.make(() => Effect.succeed(adapters), defaultHarnessSettings)
