import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react"
import { canShareGroup, isStartedByLead, type Thread } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  Check,
  Copy,
  FolderMinus,
  FolderPlus,
  GitBranch,
  GitPullRequest,
  Mail,
  Pencil,
  Undo2,
} from "lucide-react"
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
import {
  Menu,
  MenuContent,
  MenuContextTrigger,
  MenuItem,
  MenuSeparator,
} from "@/components/ui/menu"
import { copyText } from "./clipboard"
import { isLead } from "./Leads"
import { RemoveLeadItem, settleLead } from "./LeadSettling"
import { RemoveThreadsItem } from "./SettledRemoval"
import { canMarkUnread, settledThreadsAtom, standingsAtom } from "./standing"
import { ThreadName } from "./ThreadName"
import { threadGroupDialogAtom } from "./ThreadGroupDialog"
import { currentPullRequest, useThreadPullRequests } from "./ThreadPullRequest"
import {
  bringBackThread,
  markThreadUnread,
  renameThread,
  renamingThreadAtom,
  setThreadGroup,
  settleThread,
  threadsAtom,
} from "./threadsArea"

export const useIsRenaming = (threadId: string) =>
  useAtomValue(renamingThreadAtom, (renaming) => renaming === threadId)

interface MenuTarget {
  readonly thread: Thread
  readonly settled: ReadonlyArray<Thread> | null
}

export function ThreadMenu(props: { children: ReactNode }) {
  return (
    <Menu>
      {props.children}
      <MenuContent<MenuTarget> aria-label="Thread actions">
        {({ payload }) => {
          if (payload === undefined) return null

          const { thread, settled } = payload

          if (settled === null) return <ThreadItems thread={thread} settled={false} />

          return (
            <>
              {settled.length === 1 && (
                <>
                  <ThreadItems thread={thread} settled />
                  <MenuSeparator />
                </>
              )}
              {isLead(thread) ? (
                <RemoveLeadItem lead={thread} />
              ) : (
                <RemoveThreadsItem threads={settled} />
              )}
            </>
          )
        }}
      </MenuContent>
    </Menu>
  )
}

export function SettleItem(props: {
  threads: ReadonlyArray<Thread>
  settled: boolean
  children: ReactNode
}) {
  const registry = useContext(RegistryContext)
  const Icon = props.settled ? Undo2 : Check

  const change = (thread: Thread) => {
    if (props.settled) return bringBackThread(registry, thread)

    return isLead(thread) ? settleLead(registry, thread) : settleThread(registry, thread)
  }

  return (
    <MenuItem
      value="settle"
      onSelect={() => {
        for (const thread of props.threads) void change(thread)
      }}
    >
      <Icon aria-hidden className="size-4" />
      {props.children}
    </MenuItem>
  )
}

function ThreadItems(props: { thread: Thread; settled: boolean }) {
  const { thread, settled } = props
  const registry = useContext(RegistryContext)
  const setRenaming = useAtomSet(renamingThreadAtom)
  const threads = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])

  const finishedAndRead = useAtomValue(standingsAtom, (standingOf) =>
    canMarkUnread(standingOf(thread.id)),
  )

  const underLead = useAtomValue(
    settledThreadsAtom,
    (ids) =>
      isStartedByLead(thread, threads) && thread.startedBy !== null && !ids.has(thread.startedBy),
  )

  const rowShowsUnread = settled || !underLead
  const markable = finishedAndRead && rowShowsUnread
  const pullRequest = currentPullRequest(useThreadPullRequests(thread.id))
  const { branch } = thread

  return (
    <>
      <SettleItem threads={[thread]} settled={settled}>
        {settled ? "Bring back" : "Settle"}
      </SettleItem>
      {markable && (
        <MenuItem value="mark-unread" onSelect={() => void markThreadUnread(registry, thread)}>
          <Mail aria-hidden className="size-4" />
          Mark unread
        </MenuItem>
      )}
      <MenuSeparator />
      <MenuItem value="rename" onSelect={() => setRenaming(thread.id)}>
        <Pencil aria-hidden className="size-4" />
        Rename
      </MenuItem>
      {!settled && <GroupItems thread={thread} threads={threads} />}
      <MenuSeparator />
      <MenuItem value="copy-id" onSelect={() => void copyText(thread.id, "Thread ID copied")}>
        <Copy aria-hidden className="size-4" />
        Copy Thread ID
      </MenuItem>
      {branch !== null && (
        <MenuItem value="copy-branch" onSelect={() => void copyText(branch, "Branch name copied")}>
          <GitBranch aria-hidden className="size-4" />
          Copy branch name
        </MenuItem>
      )}
      {pullRequest !== undefined && (
        <MenuItem
          value="copy-pull-request"
          onSelect={() => void copyText(pullRequest.url, "PR link copied")}
        >
          <GitPullRequest aria-hidden className="size-4" />
          Copy PR link
        </MenuItem>
      )}
    </>
  )
}

function GroupItems(props: { thread: Thread; threads: ReadonlyArray<Thread> }) {
  const { thread, threads } = props
  const registry = useContext(RegistryContext)
  const askGroup = useAtomSet(threadGroupDialogAtom)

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
