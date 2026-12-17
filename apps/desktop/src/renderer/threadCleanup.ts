import { Effect, Stream } from "effect"
import { toast } from "@/components/ui/toast"
import { Backend, backendReachableAtom, backendRuntime } from "./backend"
import { rememberedKey } from "./browserAddress"

const forget = (threadId: string) =>
  Effect.gen(function* () {
    const result = yield* Effect.tryPromise(async () => {
      const cleared = await window.glass.forgetSandboxBrowser(threadId)
      localStorage.removeItem(rememberedKey(threadId))

      return cleared
    })

    if (result === "deleted")
      yield* Backend.use((backend) => backend.ConfirmThreadCleanup({ threadId }))
  }).pipe(
    Effect.catch(() =>
      Effect.sync(() =>
        toast({
          type: "error",
          title: "Couldn't clear a removed Thread's Browser data. Glass will try again on launch.",
        }),
      ),
    ),
  )

export const threadCleanupAtom = backendRuntime.atom((get) => {
  if (!get(backendReachableAtom)) return Stream.never

  return Stream.unwrap(Backend.useSync((backend) => backend.WatchThreadCleanup())).pipe(
    Stream.mapEffect((ids) => Effect.forEach(ids, forget, { discard: true })),
  )
})
