import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react"
import type { Thread, ThreadGroup } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { type ReactNode, useContext, useState } from "react"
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
import { renameThreadGroup, setThreadGroup, threadsAtom } from "./threadsArea"

const openGroupsAtom = Atom.make((get): ReadonlyArray<ThreadGroup> => {
  const settledIds = get(settledThreadsAtom)

  const groups = Option.getOrElse(AsyncResult.value(get(threadsAtom)), () => []).flatMap(
    ({ id, group }) => (settledIds.has(id) ? [] : (group ?? [])),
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

  const join = (group: ThreadGroup) => {
    if (group.id !== thread.group?.id) void setThreadGroup(registry, thread, group)
    close()
  }

  return (
    <GroupNameForm
      title="Add to group"
      action="Add"
      placeholder="Find a group or name a new one"
      onSubmit={(name) =>
        join(
          groups.find((group) => group.name.toLowerCase() === name.toLowerCase()) ?? {
            id: crypto.randomUUID(),
            name,
          },
        )
      }
    >
      {(typed) => {
        const offered = groups.filter(
          ({ id, name }) =>
            id !== thread.group?.id && name.toLowerCase().includes(typed.toLowerCase()),
        )

        return (
          offered.length > 0 && (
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
          )
        )
      }}
    </GroupNameForm>
  )
}

function RenameGroup(props: { group: ThreadGroup; close: () => void }) {
  const { group, close } = props
  const registry = useContext(RegistryContext)

  return (
    <GroupNameForm
      title="Rename group"
      action="Rename"
      initialName={group.name}
      onSubmit={(name) => {
        if (name !== group.name) void renameThreadGroup(registry, { id: group.id, name })
        close()
      }}
    />
  )
}

function GroupNameForm(props: {
  title: string
  action: string
  initialName?: string
  placeholder?: string
  onSubmit: (name: string) => void
  children?: (typed: string) => ReactNode
}) {
  const [name, setName] = useState(props.initialName ?? "")
  const typed = name.trim()

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()

        if (typed !== "") props.onSubmit(typed)
      }}
      className="contents"
    >
      <DialogHeader>
        <DialogTitle>{props.title}</DialogTitle>
      </DialogHeader>
      <Input
        aria-label="Group name"
        placeholder={props.placeholder}
        value={name}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      {props.children?.(typed)}
      <DialogFooter>
        <Button type="submit" disabled={typed === ""}>
          {props.action}
        </Button>
      </DialogFooter>
    </form>
  )
}
