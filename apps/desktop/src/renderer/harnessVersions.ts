import { type AgentHarness, isOutdated } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Backend, backendRuntime, watchBackend } from "./backend"

export const harnessVersionsAtom = watchBackend((backend) => backend.WatchHarnessVersions()).pipe(
  Atom.keepAlive,
)

export const harnessOutdatedAtom = Atom.make((get) =>
  Option.exists(AsyncResult.value(get(harnessVersionsAtom)), (versions) =>
    Object.values(versions).some(isOutdated),
  ),
)

export const upgradeHarnessAtom = backendRuntime.fn((harness: AgentHarness) =>
  Backend.use((backend) => backend.UpgradeHarness({ harness })),
)
