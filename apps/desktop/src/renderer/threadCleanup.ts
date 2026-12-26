import { Effect, Stream } from "effect"
import { toast } from "@/components/ui/toast"
import { Backend, watchBackend } from "./backend"
import { rememberedKey } from "./browserAddress"
import { lookedKey, minimisedKey } from "./leadRequests"

const forget = (threadId: string) =>
  Effect.gen(function* () {
    const result = yield* Effect.tryPromise(async () => {
      const cleared = await window.glass.forgetSandboxBrowser(threadId)
      localStorage.removeItem(rememberedKey(threadId))
      localStorage.removeItem(minimisedKey(threadId))
      localStorage.removeItem(lookedKey(threadId))

      return cleared
    })

    if (result === "deleted")
      yield* Backend.use((backend) => backend.ConfirmThreadCleanup({ threadId }))
  }).pipe(
    Effect.catch(() =>
      Effect.sync(() =>
        toast({
          type: "error",
          title: "Couldn't clear a removed Thread's saved data. Glass will try again on launch.",
        }),
      ),
    ),
  )

export const threadCleanupAtom = watchBackend((backend) =>
  backend
    .WatchThreadCleanup()
    .pipe(Stream.mapEffect((ids) => Effect.forEach(ids, forget, { discard: true }))),
)
