import { RegistryContext } from "@effect/atom-react"
import type { RemovalWarnings, Thread } from "@glass/contracts"
import { useRouter } from "@tanstack/react-router"
import { Data, Exit, Predicate } from "effect"
import { Trash2 } from "lucide-react"
import { createContext, type ReactNode, use, useContext, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { type Problem, problemOf } from "./problems"
import { checkRemoval, removeThread } from "./threadsArea"

export const rowAction =
  "opacity-0 transition-none disabled:opacity-0 group-hover/row:opacity-100 group-hover/row:disabled:opacity-100 focus-visible:opacity-100"

type RemovalWarning = Exclude<RemovalWarnings["uncommittedChanges"], "none">

const removalWarning = (thread: Thread, warning: RemovalWarning) => {
  const inSandbox = Predicate.isTagged(thread.place, "sandbox")

  if (warning === "unchecked")
    return inSandbox
      ? "Glass couldn't reach its Sandbox to check for uncommitted changes. Removing it deletes the Sandbox and everything in it."
      : `Glass couldn't check its worktree for uncommitted changes. Removing it discards any. The branch ${thread.name} and its commits stay.`

  return inSandbox
    ? "Its Sandbox has uncommitted changes, which removing it discards along with the Sandbox."
    : `Its worktree has uncommitted changes, which removing it discards. The branch ${thread.name} and its commits stay.`
}

interface RemovalDialog {
  readonly leaveIfOpen: (thread: Thread) => void
  readonly remove: (thread: Thread) => void
  readonly confirm: (thread: Thread, warning: RemovalWarning) => void
}

const RemovalDialog = createContext<RemovalDialog | null>(null)

interface RemovalAsk {
  readonly thread: Thread
  readonly warning: RemovalWarning
  readonly open: boolean
}

export function ThreadRemovals(props: { children: ReactNode }) {
  const router = useRouter()
  const registry = useContext(RegistryContext)
  const [ask, setAsk] = useState<RemovalAsk | null>(null)

  const dialog = useMemo<RemovalDialog>(() => {
    const leaveIfOpen = (thread: Thread) => {
      const open = router.state.matches.some(
        (match) => match.routeId === "/threads/$threadId" && match.params.threadId === thread.id,
      )

      if (open) void router.navigate({ to: "/threads" })
    }

    return {
      leaveIfOpen,
      remove: (thread) => {
        leaveIfOpen(thread)

        void removeThread(registry, thread)
      },
      confirm: (thread, warning) =>
        setAsk((current) => (current?.open ? current : { thread, warning, open: true })),
    }
  }, [router, registry])

  const close = () => setAsk((current) => current && { ...current, open: false })

  return (
    <RemovalDialog value={dialog}>
      {props.children}
      <ConfirmationDialog
        open={ask?.open ?? false}
        title={ask === null ? "" : `Remove ${ask.thread.name}?`}
        description={ask === null ? "" : removalWarning(ask.thread, ask.warning)}
        confirmLabel="Remove Thread"
        onConfirm={() => {
          close()

          if (ask !== null) dialog.remove(ask.thread)
        }}
        onCancel={close}
      />
    </RemovalDialog>
  )
}

export function useRemovalDialog() {
  const dialog = use(RemovalDialog)

  if (dialog === null) throw new Error("useRemovalDialog needs a ThreadRemovals around it")

  return dialog
}

type RemovalCheck = Data.TaggedEnum<{
  Idle: {}
  Checking: {}
  CheckFailed: { readonly problem: Problem }
}>

const RemovalCheck = Data.taggedEnum<RemovalCheck>()

const notChecking = RemovalCheck.Idle()

export function useRemoval(thread: Thread) {
  const registry = useContext(RegistryContext)
  const dialog = useRemovalDialog()
  const [check, setCheck] = useState<RemovalCheck>(notChecking)

  const start = async () => {
    setCheck(RemovalCheck.Checking())

    const exit = await checkRemoval(registry, thread.id)

    if (Exit.isFailure(exit))
      return setCheck(RemovalCheck.CheckFailed({ problem: problemOf(exit.cause) }))

    setCheck(notChecking)

    if (exit.value.uncommittedChanges === "none") dialog.remove(thread)
    else dialog.confirm(thread, exit.value.uncommittedChanges)
  }

  return {
    button: (
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Remove ${thread.name}`}
        disabled={RemovalCheck.$is("Checking")(check)}
        onClick={() => void start()}
        className={rowAction}
      >
        <Trash2 aria-hidden />
      </Button>
    ),
    problem: RemovalCheck.$is("CheckFailed")(check) && (
      <p role="alert" className="px-2 pt-0.5 text-xs text-destructive">
        {check.problem.detail}
      </p>
    ),
  }
}
