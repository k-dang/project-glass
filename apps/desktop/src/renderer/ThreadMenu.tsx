import { RegistryContext, useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import type { Thread } from "@glass/contracts"
import { Atom } from "effect/reactivity"
import { Copy, Pencil, Trash2 } from "lucide-react"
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
import { renameThread } from "./threadsArea"

export const renamingThreadAtom = Atom.make<string | null>(null)

export const useIsRenaming = (threadId: string) =>
  useAtomValue(renamingThreadAtom, (renaming) => renaming === threadId)

interface MenuTarget {
  readonly threads: ReadonlyArray<Thread>
  readonly settled: boolean
}

export function ThreadMenu(props: { children: ReactNode }) {
  const setRenaming = useAtomSet(renamingThreadAtom)
  const [removal, setRemoval] = useAtom(settledRemovalAtom)

  return (
    <Menu>
      {props.children}
      <MenuContent<MenuTarget> aria-label="Thread actions">
        {({ payload }) => {
          if (payload === undefined) return null

          const { threads, settled } = payload
          const only = threads.length === 1 ? threads[0] : undefined

          return (
            <>
              {only !== undefined && (
                <>
                  <MenuItem value="rename" onSelect={() => setRenaming(only.id)}>
                    <Pencil aria-hidden className="size-4" />
                    Rename
                  </MenuItem>
                  <MenuItem
                    value="copy-id"
                    onSelect={() => void copyText(only.id, "Thread ID copied")}
                  >
                    <Copy aria-hidden className="size-4" />
                    Copy Thread ID
                  </MenuItem>
                </>
              )}
              {settled && (
                <MenuItem
                  value="remove"
                  destructive
                  disabled={removal === "removing"}
                  onSelect={() => setRemoval({ threads })}
                >
                  <Trash2 aria-hidden className="size-4" />
                  {only === undefined ? `Remove ${threads.length} Threads` : "Remove Thread"}
                </MenuItem>
              )}
            </>
          )
        }}
      </MenuContent>
    </Menu>
  )
}

export function ThreadMenuTrigger(
  props: MenuTarget & {
    renaming: boolean
    render: NonNullable<ComponentProps<typeof MenuContextTrigger>["render"]>
    children: ReactNode
  },
) {
  const { threads, settled } = props

  return (
    <MenuContextTrigger
      payload={{ threads, settled } satisfies MenuTarget}
      disabled={props.renaming}
      render={props.render}
    >
      {props.children}
    </MenuContextTrigger>
  )
}

export function ThreadNameInput(props: { thread: Thread; className?: string }) {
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

    const row = input.closest("li")
    const name = input.value.trim()

    flushSync(() => registry.set(renamingThreadAtom, null))

    if (refocus) row?.querySelector("a")?.focus({ preventScroll: true })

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
