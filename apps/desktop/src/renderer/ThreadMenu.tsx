import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react"
import { canShareGroup, type Thread } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Copy, FolderPlus, FolderMinus, Pencil } from "lucide-react"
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
import { RemoveThreadsItem } from "./SettledRemoval"
import { ThreadName } from "./ThreadName"
import { threadGroupDialogAtom } from "./ThreadGroupDialog"
import { renameThread, renamingThreadAtom, setThreadGroup, threadsAtom } from "./threadsArea"

export const useIsRenaming = (threadId: string) =>
  useAtomValue(renamingThreadAtom, (renaming) => renaming === threadId)

interface MenuTarget {
  readonly thread: Thread
  readonly settled: ReadonlyArray<Thread> | null
}

export function ThreadMenu(props: { children: ReactNode }) {
  const setRenaming = useAtomSet(renamingThreadAtom)

  return (
    <Menu>
      {props.children}
      <MenuContent<MenuTarget> aria-label="Thread actions">
        {({ payload }) => {
          if (payload === undefined) return null

          const { thread, settled } = payload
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
              {settled === null && <GroupItems thread={thread} />}
              {settled !== null && <RemoveThreadsItem threads={settled} />}
            </>
          )
        }}
      </MenuContent>
    </Menu>
  )
}

function GroupItems(props: { thread: Thread }) {
  const { thread } = props
  const registry = useContext(RegistryContext)
  const askGroup = useAtomSet(threadGroupDialogAtom)
  const threads = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])

  if (!canShareGroup(thread, threads)) return null

  return (
    <>
      <MenuItem value="add-to-group" onSelect={() => askGroup({ add: thread })}>
        <FolderPlus aria-hidden className="size-4" />
        {thread.group === null ? "Add to group…" : "Move to another group…"}
      </MenuItem>
      {thread.group !== null && (
        <MenuItem value="leave-group" onSelect={() => void setThreadGroup(registry, thread, null)}>
          <FolderMinus aria-hidden className="size-4" />
          Remove from group
        </MenuItem>
      )}
    </>
  )
}

export function ThreadMenuTrigger({
  thread,
  settled = null,
  ...props
}: {
  thread: Thread
  settled?: ReadonlyArray<Thread> | null
  render: NonNullable<ComponentProps<typeof MenuContextTrigger>["render"]>
  children: ReactNode
}) {
  return (
    <MenuContextTrigger
      payload={{ thread, settled } satisfies MenuTarget}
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
