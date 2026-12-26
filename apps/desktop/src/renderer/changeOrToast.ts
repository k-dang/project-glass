import { type Effect, Exit } from "effect"
import type { AtomRegistry } from "effect/reactivity"
import { toast } from "@/components/ui/toast"
import { Backend, type BackendError, backendRuntimeOf } from "./backend"
import { problemOf, problemText } from "./problems"

export const changeOrToast = async <A>(
  registry: AtomRegistry.AtomRegistry,
  call: (backend: Backend["Service"]) => Effect.Effect<A, BackendError>,
  failed: string,
) => {
  const exit = await backendRuntimeOf(registry).runPromiseExit(Backend.use(call))

  if (Exit.isSuccess(exit)) return exit.value

  toast({ type: "error", title: failed, description: problemText(problemOf(exit.cause)) })

  return null
}
