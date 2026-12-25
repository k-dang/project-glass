import { RegistryContext, useAtom } from "@effect/atom-react"
import type { KeptThread, Thread } from "@glass/contracts"
import { useRouter } from "@tanstack/react-router"
import { Atom } from "effect/reactivity"
import { useContext } from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { removeSettledThreads } from "./threadsArea"

function useLeaveIfRemoved() {
  const router = useRouter()

  return (removed: ReadonlyArray<string>) => {
    const isOpen = router.state.matches.some(
      (match) => match.routeId === "/threads/$threadId" && removed.includes(match.params.threadId),
    )

    if (isOpen) void router.navigate({ to: "/threads" })
  }
}

const keptBecause: Record<KeptThread["reason"], string> = {
  uncommittedChanges: "Uncommitted changes",
  unchecked: "Couldn't check",
}

type SettledRemoval =
  | null
  | "removing"
  | { threads: ReadonlyArray<Thread> }
  | { kept: ReadonlyArray<KeptThread>; selected: ReadonlySet<string> }

export const settledRemovalAtom = Atom.make<SettledRemoval>(null).pipe(Atom.keepAlive)

export function SettledRemovalDialog() {
  const registry = useContext(RegistryContext)
  const leaveIfRemoved = useLeaveIfRemoved()
  const [removal, setRemoval] = useAtom(settledRemovalAtom)

  if (removal === null || removal === "removing") return null

  const remove = async (threads: ReadonlyArray<Thread>, force: boolean) => {
    if (registry.get(settledRemovalAtom) !== removal) return
    setRemoval("removing")
    const { removed, kept } = await removeSettledThreads(registry, threads, force)
    setRemoval(kept.length ? { kept, selected: new Set<string>() } : null)
    leaveIfRemoved(removed)
  }

  if ("threads" in removal) {
    const { threads } = removal

    return (
      <ConfirmationDialog
        open
        title={
          threads.length === 1
            ? "Remove 1 Settled Thread?"
            : `Remove ${threads.length} Settled Threads?`
        }
        description="Glass removes each one, deleting its worktree or Sandbox and its transcript. Branches, their commits and your own folders stay. It asks again before removing any with uncommitted changes."
        confirmLabel="Remove Threads"
        onConfirm={() => void remove(threads, false)}
        onCancel={() => setRemoval(null)}
      />
    )
  }

  const { kept, selected } = removal
  const multiple = kept.length > 1
  const chosen = kept.filter(({ thread }) => !multiple || selected.has(thread.id))

  return (
    <ConfirmationDialog
      open
      title={multiple ? "Choose kept Threads to remove" : "Remove 1 kept Thread anyway?"}
      description="Glass kept these because they have uncommitted changes, or it couldn't check. Removing them anyway deletes that work with their worktrees or Sandboxes."
      confirmLabel="Remove anyway"
      confirmDisabled={chosen.length === 0}
      onConfirm={() =>
        void remove(
          chosen.map(({ thread }) => thread),
          true,
        )
      }
      onCancel={() => setRemoval(null)}
    >
      <ul className="flex max-h-[40vh] flex-col gap-2 overflow-y-auto p-1 text-sm">
        {kept.map(({ thread, reason }) => (
          <li key={thread.id}>
            <label className="flex min-w-0 items-center gap-3">
              {multiple && (
                <Checkbox
                  aria-label={thread.name}
                  checked={selected.has(thread.id)}
                  onCheckedChange={(checked) => {
                    const next = new Set(selected)

                    if (checked) next.add(thread.id)
                    else next.delete(thread.id)
                    setRemoval({ kept, selected: next })
                  }}
                />
              )}
              <span className="min-w-0 flex-1 font-medium wrap-anywhere">{thread.name}</span>
              <span className="shrink-0 text-muted-foreground">{keptBecause[reason]}</span>
            </label>
          </li>
        ))}
      </ul>
    </ConfirmationDialog>
  )
}
