import type { NewSwarm, SwarmPeer } from "@glass/contracts"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { worktreeFolder } from "../src/LocalPlacement"
import { swarmBranch } from "../src/SwarmStore"
import { repository, threadsWithGit } from "./threadsFixture"

export const peer: SwarmPeer = { harness: "pi", model: null, effort: null }

export const swarmFixture = Effect.gen(function* () {
  const f = yield* threadsWithGit
  yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

  const input: NewSwarm = {
    id: randomUUID(),
    objective: "Trace the missing Turn",
    repository,
    peers: [peer, peer],
    permissionMode: "default",
    recruitment: "ask",
    baseBranch: "main",
  }

  const data = join(f.home, ".project-glass")
  const folder = worktreeFolder(data, repository, swarmBranch(input.id))

  return { ...f, input, folder }
})
