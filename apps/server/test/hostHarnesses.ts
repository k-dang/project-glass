import { defaultHarnessSettings } from "@glass/contracts"
import { Effect } from "effect"
import { HostHarnesses } from "../src/agentHost/HostHarnesses"
import type { Harnesses } from "../src/agentHost/HostThreads"

export const fixedHarnesses = (adapters: Harnesses) =>
  HostHarnesses.make(() => Effect.succeed(adapters), defaultHarnessSettings)
