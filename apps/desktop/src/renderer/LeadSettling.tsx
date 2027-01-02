import { RegistryContext, useAtom, useAtomSet } from "@effect/atom-react"
import type { Thread } from "@glass/contracts"
import { Effect, Option, Predicate } from "effect"
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity"
import { AlarmClock, Trash2 } from "lucide-react"
import { useContext, useState } from "react"
import { MenuItem } from "@/components/ui/menu"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { isLead, type ThreadWithLead } from "./Leads"
import { useLeaveIfRemoved } from "./SettledRemoval"
import { scheduleText } from "./scheduleText"
import {
  isBusy,
  settledThreadsAtom,
  StandingIcon,
  standingsAtom,
  waitingLook,
  workingLook,
} from "./standing"
import type { StatusLabel } from "./status"
import {
  removeThread,
  schedulesAtom,
  settleThread,
  threadsAtom,
  threadsOfLeadAtom,
} from "./threadsArea"

interface Stopping {
  readonly id: string
  readonly name: string
  readonly look: StatusLabel
}

type Asked =
  | { readonly settle: Thread; readonly stopping: ReadonlyArray<Stopping> }
  | { readonly remove: ThreadWithLead }

const askedAtom = Atom.make<Asked | null>(null).pipe(Atom.keepAlive)

const commandRunningLook: StatusLabel = { ...workingLook, label: "Command running" }

const scheduleLook = (label: string): StatusLabel => ({
  label,
  icon: AlarmClock,
  tone: "text-muted-foreground",
})

const stoppedWith = async (
  registry: AtomRegistry.AtomRegistry,
  lead: ThreadWithLead,
): Promise<ReadonlyArray<Stopping>> => {
  const listed = await Effect.runPromise(
    Effect.option(AtomRegistry.getResult(registry, schedulesAtom)),
  )

  const threads = Option.getOrElse(AsyncResult.value(registry.get(threadsAtom)), () => [])
  const settled = registry.get(settledThreadsAtom)
  const standingOf = registry.get(standingsAtom)

  const settling = new Set([
    lead.id,
    ...registry
      .get(threadsOfLeadAtom(lead.id))
      .map(({ id }) => id)
      .filter((id) => !settled.has(id)),
  ])

  const working = threads
    .filter(({ id, sideChat }) => settling.has(sideChat?.of ?? id))
    .flatMap(({ id, name }): ReadonlyArray<Stopping> => {
      const standing = standingOf(id)

      if (Predicate.isTagged(standing, "Waiting")) return [{ id, name, look: waitingLook }]

      if (isBusy(standing)) return [{ id, name, look: workingLook }]

      return Predicate.isTagged(standing, "Idle") && standing.commandRunning
        ? [{ id, name, look: commandRunningLook }]
        : []
    })

  const schedules = Option.match(listed, {
    onNone: (): ReadonlyArray<Stopping> => [
      { id: "schedules", name: "Any Schedules", look: scheduleLook("Couldn't check") },
    ],
    onSome: (all) =>
      all
        .filter(({ thread }) => settling.has(thread.id))
        .map(({ id, note, schedule, nextDue }) => {
          const { label, details } = scheduleText(schedule, note, nextDue)

          return { id, name: label, look: scheduleLook(details.join(" · ")) }
        }),
  })

  return [...working, ...schedules]
}

export const settle = async (registry: AtomRegistry.AtomRegistry, thread: Thread) => {
  const stopping = isLead(thread) ? await stoppedWith(registry, thread) : []

  if (stopping.length === 0) await settleThread(registry, thread)
  else registry.set(askedAtom, { settle: thread, stopping })
}

export function RemoveLeadItem(props: { lead: ThreadWithLead }) {
  const ask = useAtomSet(askedAtom)

  return (
    <MenuItem value="remove" destructive onSelect={() => ask({ remove: props.lead })}>
      <Trash2 aria-hidden className="size-4" />
      Remove Lead
    </MenuItem>
  )
}

export function LeadSettlingDialog() {
  const registry = useContext(RegistryContext)
  const leaveIfRemoved = useLeaveIfRemoved()
  const [asked, setAsked] = useAtom(askedAtom)
  const [shown, setShown] = useState(asked)

  if (asked !== null && asked !== shown) setShown(asked)

  if (shown === null) return null

  const close = () => setAsked(null)

  if ("remove" in shown) {
    const lead = shown.remove

    return (
      <ConfirmationDialog
        open={asked !== null}
        title={`Remove ${lead.name}?`}
        description={`Glass deletes its transcript and its Squad's Notes, ${removedWith(lead)}. The Threads it started stay.`}
        confirmLabel="Remove Lead"
        onConfirm={() => {
          close()
          leaveIfRemoved([lead.id])
          void removeThread(registry, lead)
        }}
        onCancel={close}
      />
    )
  }

  const lead = shown.settle

  return (
    <ConfirmationDialog
      open={asked !== null}
      title={`Settle ${lead.name}?`}
      description="Glass stops the work below and settles the Threads it started. The chat, Notes and branches stay, and you can bring the Lead back."
      confirmLabel="Settle Lead"
      confirmVariant="default"
      onConfirm={() => {
        close()
        void settleThread(registry, lead)
      }}
      onCancel={close}
    >
      <ul
        aria-label="What stops"
        className="flex max-h-[40vh] flex-col gap-2 overflow-y-auto p-1 text-sm"
      >
        {shown.stopping.map(({ id, name, look }) => (
          <li key={id} className="flex min-w-0 items-center gap-2">
            <StandingIcon look={look} />
            <span className="min-w-0 flex-1 font-medium wrap-anywhere">{name}</span>
            <span className="shrink-0 text-muted-foreground">{look.label}</span>
          </li>
        ))}
      </ul>
    </ConfirmationDialog>
  )
}

const removedWith = ({ checkout, place, usersFolder }: Thread) => {
  if (usersFolder !== null) return `and leaves ${usersFolder.path} as it is`

  if (Predicate.isTagged(place, "sandbox"))
    return "along with its Sandbox and any work there that isn't pushed"

  return checkout === null
    ? "along with its folder and any files it left there"
    : "along with its worktree and any uncommitted work there"
}
