import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react"
import type { Thread, ThreadGroup } from "@glass/contracts"
import { Atom } from "effect/reactivity"
import { type FormEvent, useContext, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { settledThreadsAtom } from "./standing"
import { listedThreads, renameThreadGroup, setThreadGroup, threadsAtom } from "./threadsArea"

const openGroupsAtom = Atom.make((get): ReadonlyArray<ThreadGroup> => {
  const settledIds = get(settledThreadsAtom)

  const groups = listedThreads(get(threadsAtom)).flatMap(({ id, group }) =>
    settledIds.has(id) ? [] : (group ?? []),
  )

  return [...new Map(groups.map((group) => [group.id, group])).values()].toSorted((one, other) =>
    one.name.localeCompare(other.name),
  )
})

type Asked = { readonly add: Thread } | { readonly rename: ThreadGroup }

export const threadGroupDialogAtom = Atom.make<Asked | null>(null).pipe(Atom.keepAlive)

export function ThreadGroupDialog() {
  const [asked, setAsked] = useAtom(threadGroupDialogAtom)
  const [shown, setShown] = useState<Asked | null>(null)

  if (asked !== null && asked !== shown) setShown(asked)

  const close = () => setAsked(null)

  return (
    <Dialog
      open={asked !== null}
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent>
        {shown === null ? null : "add" in shown ? (
          <AddToGroup key={shown.add.id} thread={shown.add} close={close} />
        ) : (
          <RenameGroup key={shown.rename.id} group={shown.rename} close={close} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function AddToGroup(props: { thread: Thread; close: () => void }) {
  const { thread, close } = props
  const registry = useContext(RegistryContext)
  const groups = useAtomValue(openGroupsAtom)
  const [name, setName] = useState("")
  const typed = name.trim()

  const offered = groups.filter(
    (group) =>
      group.id !== thread.group?.id && group.name.toLowerCase().includes(typed.toLowerCase()),
  )

  const join = (group: ThreadGroup) => {
    void setThreadGroup(registry, [thread], group)
    close()
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()

    if (typed === "") return

    const existing = offered.find((group) => group.name.toLowerCase() === typed.toLowerCase())
    join(existing ?? { id: crypto.randomUUID(), name: typed })
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Add to group</DialogTitle>
      </DialogHeader>
      <Input
        aria-label="Group name"
        placeholder="Find a group or name a new one"
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      {offered.length > 0 && (
        <ul aria-label="Thread groups" className="flex max-h-60 flex-col overflow-y-auto">
          {offered.map((group) => (
            <li key={group.id}>
              <Button
                variant="bare"
                onClick={() => join(group)}
                className="w-full cursor-pointer truncate rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              >
                {group.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <DialogFooter>
        <Button type="submit" disabled={typed === ""}>
          Add
        </Button>
      </DialogFooter>
    </form>
  )
}

function RenameGroup(props: { group: ThreadGroup; close: () => void }) {
  const { group, close } = props
  const registry = useContext(RegistryContext)
  const [name, setName] = useState(group.name)
  const typed = name.trim()

  const submit = (event: FormEvent) => {
    event.preventDefault()

    if (typed === "") return

    if (typed !== group.name) void renameThreadGroup(registry, { id: group.id, name: typed })
    close()
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Rename group</DialogTitle>
      </DialogHeader>
      <Input
        aria-label="Group name"
        value={name}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      <DialogFooter>
        <Button type="submit" disabled={typed === ""}>
          Rename
        </Button>
      </DialogFooter>
    </form>
  )
}
