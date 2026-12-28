import type { TurnEnded } from "@glass/contracts"
import { Effect, Predicate, Queue } from "effect"
import { randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import type { SessionCopy } from "../src/agentHost/adapter"
import { piAdapter } from "../src/agentHost/piAdapter"
import { glassToolsBackend } from "./adapterSessions"
import { bundledPi } from "./demoThread"
import { type FakeModelSettings, fakeModelProvider } from "./fakeModelProvider"
import { stubHome } from "./harness"
import type { PiSettings } from "./piLogin"
import { asWritten } from "../src/prompt"

export const livePi = Effect.fnUntraced(function* (
  home: string,
  fake: FakeModelSettings,
  settings?: PiSettings,
) {
  stubHome(home)
  vi.stubEnv("PI_OFFLINE", "1")
  const folder = join(home, "work")
  mkdirSync(folder)
  const provider = yield* fakeModelProvider(home, fake, settings)
  const { tools } = yield* glassToolsBackend("live-pi")
  const adapter = yield* piAdapter(bundledPi)

  const open = Effect.fnUntraced(function* (copy?: SessionCopy) {
    const thread = randomUUID()
    const ends = yield* Queue.unbounded<typeof TurnEnded.Type>()

    const session = yield* adapter.start({
      folder,
      instructions: "Follow the user",
      thread,
      skills: [],
      tools,
      ...(copy !== undefined && { copy }),
      turnChanged: () => Effect.void,
      workingChanged: () => Effect.void,
      report: (event) =>
        (Predicate.isTagged(event, "TurnEnded") ? Queue.offer(ends, event) : Effect.void).pipe(
          Effect.as(false),
        ),
    })

    return {
      thread,
      session,
      ending: Queue.take(ends).pipe(Effect.map(({ ended }) => ended.ending)),
      send: (turnId: string, message: string) =>
        session.startTurn(turnId, {
          prompt: asWritten(message),
          message,
          images: [],
          context: null,
        }),
    }
  })

  return { provider, open }
})
