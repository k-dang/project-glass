import type { Thread, ThreadStanding } from "@glass/contracts"
import { Array as Arr, Equivalence, Option, Predicate } from "effect"
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity"
import { Backend } from "./backend"
import { changeOrToast, valueOrToast } from "./changeOrToast"
import { listedOnceCreated, threadsAtom, threadStandingsAtom } from "./threadsArea"

interface ListedSideChat {
  readonly thread: Thread
  readonly standing: ThreadStanding | undefined
}

const sameSideChats = Arr.makeEquivalence(
  Equivalence.Struct({
    thread: Equivalence.strictEqual<Thread>(),
    standing: Equivalence.strictEqual<ThreadStanding | undefined>(),
  }),
)

export const sideChatsAtom = Atom.family((threadId: string) =>
  Atom.make((get): ReadonlyArray<ListedSideChat> => {
    const standings = Option.getOrUndefined(AsyncResult.value(get(threadStandingsAtom)))

    return Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => [])
      .filter(({ sideChat }) => sideChat?.of === threadId)
      .map((thread) => ({ thread, standing: standings?.get(thread.id) }))
  }).pipe(Atom.withEquality(sameSideChats)),
)

export const shownSideChatAtom = Atom.family((_threadId: string) => Atom.make<string | null>(null))

export const waitsOnUser = ({ standing }: ListedSideChat) => Predicate.isTagged(standing, "Waiting")

export const openSideChat = async (registry: AtomRegistry.AtomRegistry, threadId: string) =>
  valueOrToast(
    await listedOnceCreated(
      registry,
      Backend.use((backend) => backend.OpenSideChat({ threadId })),
    ),
    "Couldn't open a side chat",
  )

export const closeSideChat = (registry: AtomRegistry.AtomRegistry, threadId: string) =>
  changeOrToast(
    registry,
    (backend) => backend.CloseSideChat({ threadId }),
    "Couldn't delete the empty side chat",
  )
