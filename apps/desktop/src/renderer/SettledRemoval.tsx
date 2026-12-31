import { RegistryContext, useAtom } from "@effect/atom-react"
import type { KeptThread, Thread } from "@glass/contracts"
import { useRouter } from "@tanstack/react-router"
import { Atom } from "effect/reactivity"
import { useContext, useState } from "react"
import { Trash2 } from "lucide-react"
import { MenuItem } from "@/components/ui/menu"
import { Checkbox } from "@/components/ui/checkbox"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { removeSettledThreads } from "./threadsArea"

export function useLeaveIfRemoved() {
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

interface Asked {
  readonly threads: ReadonlyArray<Thread>
}

interface Choice {
  readonly kept: ReadonlyArray<KeptThread>
  readonly selected: ReadonlySet<string>
}

type SettledRemoval = null | "removing" | Asked | Choice

export const settledRemovalAtom = Atom.make<SettledRemoval>(null).pipe(Atom.keepAlive)

export function RemoveThreadsItem(props: { threads: ReadonlyArray<Thread> }) {
  const { threads } = props
  const [removal, setRemoval] = useAtom(settledRemovalAtom)

  return (
    <MenuItem
      value="remove"
      destructive
      disabled={removal === "removing"}
      onSelect={() => setRemoval({ threads })}
    >
      <Trash2 aria-hidden className="size-4" />
      {threads.length === 1 ? "Remove Thread" : `Remove ${threads.length} Threads`}
    </MenuItem>
  )
}

export function SettledRemovalDialog() {
  const registry = useContext(RegistryContext)
  const leaveIfRemoved = useLeaveIfRemoved()
  const [removal, setRemoval] = useAtom(settledRemovalAtom)
  const [asked, setAsked] = useState<Asked | null>(null)
  const [choice, setChoice] = useState<Choice | null>(null)

  if (removal !== null && removal !== "removing") {
    if ("kept" in removal) {
      if (removal !== choice) setChoice(removal)
    } else if (removal !== asked) setAsked(removal)
  }

  const remove = async (confirmed: Asked | Choice, threads: ReadonlyArray<Thread>) => {
    if (registry.get(settledRemovalAtom) !== confirmed) return
    setRemoval("removing")
    const { removed, kept } = await removeSettledThreads(registry, threads, "kept" in confirmed)
    setRemoval(kept.length ? { kept, selected: new Set<string>() } : null)
    leaveIfRemoved(removed)
  }

  return (
    <>
      {asked !== null && (
        <ConfirmationDialog
          open={removal === asked}
          title={
            asked.threads.length === 1
              ? "Remove 1 Settled Thread?"
              : `Remove ${asked.threads.length} Settled Threads?`
          }
          description="Glass removes each one, deleting its worktree or Sandbox and its transcript. Branches, their commits, your own folders and the folders of Threads with no repository stay. It asks again before removing any with uncommitted changes."
          confirmLabel="Remove Threads"
          onConfirm={() => void remove(asked, asked.threads)}
          onCancel={() => setRemoval(null)}
        />
      )}
      {choice !== null && (
        <KeptThreadsDialog
          open={removal === choice}
          choice={choice}
          onSelect={(selected) => setRemoval({ kept: choice.kept, selected })}
          onConfirm={(threads) => void remove(choice, threads)}
          onCancel={() => setRemoval(null)}
        />
      )}
    </>
  )
}

function KeptThreadsDialog(props: {
  open: boolean
  choice: Choice
  onSelect: (selected: ReadonlySet<string>) => void
  onConfirm: (threads: ReadonlyArray<Thread>) => void
  onCancel: () => void
}) {
  const { kept, selected } = props.choice
  const multiple = kept.length > 1
  const chosen = kept.filter(({ thread }) => !multiple || selected.has(thread.id))

  return (
    <ConfirmationDialog
      open={props.open}
      title={multiple ? "Choose kept Threads to remove" : "Remove 1 kept Thread anyway?"}
      description="Glass kept these because they have uncommitted changes, or it couldn't check. Removing them anyway deletes that work with their worktrees or Sandboxes. Your own folders and the folders of Threads with no repository stay."
      confirmLabel="Remove anyway"
      confirmDisabled={chosen.length === 0}
      onConfirm={() => props.onConfirm(chosen.map(({ thread }) => thread))}
      onCancel={props.onCancel}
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
                    props.onSelect(next)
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
