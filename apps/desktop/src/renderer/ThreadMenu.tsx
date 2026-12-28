import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import type { Thread } from "@glass/contracts"
import { Copy, FolderPlus, FolderMinus, Pencil, Trash2 } from "lucide-react"
import { cn } from "cn"
import {
  type ComponentProps,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { flushSync } from "react-dom"
import { Input } from "@/components/ui/input"
import { Menu, MenuContent, MenuContextTrigger, MenuItem } from "@/components/ui/menu"
import { copyText } from "./clipboard"
import { settledRemovalAtom } from "./SettledRemoval"
import { ThreadName } from "./ThreadName"
import { threadGroupDialogAtom } from "./ThreadGroupDialog"
import { renameThread, renamingThreadAtom, setThreadGroup } from "./threadsArea"

export const useIsRenaming = (threadId: string) =>
  useAtomValue(renamingThreadAtom, (renaming) => renaming === threadId)

interface MenuTarget {
  readonly thread: Thread
  readonly settled: ReadonlyArray<Thread> | null
  readonly groups: boolean
}

export function ThreadMenu(props: { children: ReactNode }) {
  const registry = useContext(RegistryContext)
  const askGroup = useAtomSet(threadGroupDialogAtom)
  const setRenaming = useAtomSet(renamingThreadAtom)
  const [removal, setRemoval] = useAtom(settledRemovalAtom)

  return (
    <Menu>
      {props.children}
      <MenuContent<MenuTarget> aria-label="Thread actions">
        {({ payload }) => {
          if (payload === undefined) return null

          const { thread, settled, groups } = payload
          const several = settled !== null && settled.length > 1

          return (
            <>
              {!several && (
                <>
                  <MenuItem value="rename" onSelect={() => setRenaming(thread.id)}>
                    <Pencil aria-hidden className="size-4" />
                    Rename
                  </MenuItem>
                  <MenuItem
                    value="copy-id"
                    onSelect={() => void copyText(thread.id, "Thread ID copied")}
                  >
                    <Copy aria-hidden className="size-4" />
                    Copy Thread ID
                  </MenuItem>
                </>
              )}
              {groups && (
                <MenuItem value="add-to-group" onSelect={() => askGroup({ add: thread })}>
                  <FolderPlus aria-hidden className="size-4" />
                  {thread.group === null ? "Add to group…" : "Move to another group…"}
                </MenuItem>
              )}
              {groups && thread.group !== null && (
                <MenuItem
                  value="leave-group"
                  onSelect={() => void setThreadGroup(registry, [thread], null)}
                >
                  <FolderMinus aria-hidden className="size-4" />
                  Remove from group
                </MenuItem>
              )}
              {settled !== null && (
                <MenuItem
                  value="remove"
                  destructive
                  disabled={removal === "removing"}
                  onSelect={() => setRemoval({ threads: settled })}
                >
                  <Trash2 aria-hidden className="size-4" />
                  {several ? `Remove ${settled.length} Threads` : "Remove Thread"}
                </MenuItem>
              )}
            </>
          )
        }}
      </MenuContent>
    </Menu>
  )
}

export function ThreadMenuTrigger({
  thread,
  settled = null,
  groups = false,
  ...props
}: {
  thread: Thread
  settled?: ReadonlyArray<Thread> | null
  groups?: boolean
  render: NonNullable<ComponentProps<typeof MenuContextTrigger>["render"]>
  children: ReactNode
}) {
  return (
    <MenuContextTrigger
      payload={{ thread, settled, groups } satisfies MenuTarget}
      disabled={useIsRenaming(thread.id)}
      {...props}
    />
  )
}

export function EditableThreadName(props: {
  thread: Thread
  className: string
  inputClassName: string
}) {
  const { thread } = props

  return useIsRenaming(thread.id) ? (
    <ThreadNameInput thread={thread} className={props.inputClassName} />
  ) : (
    <ThreadName name={thread.name} className={props.className} />
  )
}

function ThreadNameInput(props: { thread: Thread; className: string }) {
  const { thread } = props
  const registry = useContext(RegistryContext)
  const [before] = useState(thread.name)
  const field = useRef<HTMLInputElement>(null)

  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true })
    field.current?.select()
  }, [])

  const close = (
    input: HTMLInputElement,
    { save, refocus }: { save: boolean; refocus: boolean },
  ) => {
    const alreadyClosed = registry.get(renamingThreadAtom) !== thread.id

    if (alreadyClosed) return

    const list = input.closest("nav")
    const name = input.value.trim()

    flushSync(() => registry.set(renamingThreadAtom, null))

    if (refocus) {
      const link = list?.querySelector<HTMLElement>(`a[href$="/threads/${thread.id}"]`)

      ;(link ?? list)?.focus({ preventScroll: true })
    }

    if (save && name !== "" && name !== before) void renameThread(registry, thread, name)
  }

  return (
    <Input
      ref={field}
      data-holds-shortcuts
      aria-label="Thread name"
      defaultValue={before}
      onBlur={(event) => {
        const onlyWindowLostFocus = document.activeElement === event.currentTarget

        if (!onlyWindowLostFocus) close(event.currentTarget, { save: true, refocus: false })
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return

        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault()
          close(event.currentTarget, { save: event.key === "Enter", refocus: true })
        }
      }}
      className={cn("-mx-1 h-5 w-auto flex-1 rounded-sm px-1 py-0 md:text-sm", props.className)}
    />
  )
}
