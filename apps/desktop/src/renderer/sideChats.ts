import type { Thread } from "@glass/contracts"
import { Exit, Option, Predicate } from "effect"
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity"
import { toast } from "@/components/ui/toast"
import { Backend } from "./backend"
import { changeOrToast } from "./changeOrToast"
import { problemOf, problemText } from "./problems"
import { listedOnceCreated, threadsAtom, threadStandingsAtom } from "./threadsArea"

const sameThreads = (a: ReadonlyArray<Thread>, b: ReadonlyArray<Thread>) =>
  a.length === b.length && a.every((thread, index) => thread === b[index])

export const sideChatsAtom = Atom.family((threadId: string) =>
  Atom.make((get) =>
    Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => []).filter(
      ({ sideChat }) => sideChat?.of === threadId,
    ),
  ).pipe(Atom.withEquality(sameThreads)),
)

export const waitingSideChatsAtom = Atom.family((threadId: string) =>
  Atom.make((get) => {
    const standings = Option.getOrUndefined(AsyncResult.value(get(threadStandingsAtom)))

    return get(sideChatsAtom(threadId)).filter(({ id }) =>
      Predicate.isTagged(standings?.get(id), "Waiting"),
    )
  }).pipe(Atom.withEquality(sameThreads)),
)

export const openSideChat = async (registry: AtomRegistry.AtomRegistry, threadId: string) => {
  const exit = await listedOnceCreated(
    registry,
    Backend.use((backend) => backend.OpenSideChat({ threadId })),
  )

  if (Exit.isSuccess(exit)) return exit.value

  toast({
    type: "error",
    title: "Couldn't open a side chat",
    description: problemText(problemOf(exit.cause)),
  })

  return null
}

export const closeSideChat = (registry: AtomRegistry.AtomRegistry, threadId: string) =>
  changeOrToast(
    registry,
    (backend) => backend.CloseSideChat({ threadId }),
    "Couldn't delete the empty side chat",
  )
