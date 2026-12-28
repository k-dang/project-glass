import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react"
import { referenceKey, type Thread, workplaceOf } from "@glass/contracts"
import { useParams } from "@tanstack/react-router"
import { cn } from "cn"
import {
  Check,
  ChevronRight,
  Ellipsis,
  FolderMinus,
  GitPullRequest,
  Pencil,
  Undo2,
} from "lucide-react"
import { memo, useContext, useMemo } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Menu, MenuContent, MenuContextTrigger, MenuItem, MenuTrigger } from "@/components/ui/menu"
import { RemoveThreadsItem } from "./SettledRemoval"
import { markerOf, mostUrgent, StandingIcon, standingsAtom } from "./standing"
import { threadGroupDialogAtom } from "./ThreadGroupDialog"
import {
  BringBackButton,
  CompactThreadRow,
  hiddenUnderRowAction,
  SettleButton,
} from "./threadRowParts"
import {
  bringBackThread,
  foldedGroupsAtom,
  type GroupedThreads,
  openSettledGroupsAtom,
  pullRequestsOfThreadAtom,
  repositoryName,
  settleThread,
  type SidebarRow,
  ungroupThreads,
} from "./threadsArea"
import {
  isThreadRow,
  rowAttributes,
  startedKind,
  type ThreadPosition,
  type ThreadSection,
  useThreadWindow,
} from "./threadSidebar"

export const useOpenGroups = (settled: boolean, rows: ReadonlyArray<SidebarRow>) => {
  const folded = useAtomValue(foldedGroupsAtom)
  const openSettled = useAtomValue(openSettledGroupsAtom)

  return useMemo(
    () =>
      new Map(
        rows.flatMap((row) =>
          !isThreadRow(row) && (settled ? openSettled.has(row.id) : !folded.has(row.id))
            ? [[row.id, row.members] as const]
            : [],
        ),
      ),
    [settled, rows, folded, openSettled],
  )
}

export function ThreadGroupRow(
  props: ThreadPosition & {
    section: ThreadSection
    group: GroupedThreads
    open: boolean
  },
) {
  const { section, group, open } = props
  const settled = section === "settled"
  const { id, name, members } = group
  const registry = useContext(RegistryContext)
  const askGroup = useAtomSet(threadGroupDialogAtom)
  const setToggled = useAtomSet(settled ? openSettledGroupsAtom : foldedGroupsAtom)
  const openId = useParams({ strict: false }).threadId
  const hidesOpenThread = !open && members.some((member) => member.id === openId)

  const pullRequests = useAtomValue(
    pullRequestsOfThreadAtom,
    (pullRequestsOf) =>
      new Set(
        members.flatMap((member) => pullRequestsOf(member.id).map(({ ref }) => referenceKey(ref))),
      ).size,
  )

  const look = useAtomValue(standingsAtom, (standingOf) =>
    open ? null : mostUrgent(members.map((member) => markerOf(standingOf(member.id)))),
  )

  const toggle = () =>
    setToggled((current) => {
      const next = new Set(current)

      if (!next.delete(id)) next.add(id)

      return next
    })

  return (
    <Collapsible
      open={open}
      onOpenChange={toggle}
      render={<li {...rowAttributes(props, id)} />}
      data-shift-key={`${section}:group:${id}`}
    >
      <Menu>
        <MenuContextTrigger render={<div className="group/row relative" />}>
          <CollapsibleTrigger
            aria-current={hidesOpenThread || undefined}
            className="flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 text-left text-sm font-semibold outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=true]:bg-accent"
          >
            <ChevronRight
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ease-out motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {pullRequests > 0 && (
              <span className="flex shrink-0 items-center gap-0.5 text-xs font-normal text-muted-foreground tabular-nums">
                <GitPullRequest aria-hidden className="size-3" />
                {pullRequests}
                <span className="sr-only">{pullRequests === 1 ? " PR" : " PRs"}</span>
              </span>
            )}
            <span
              className={cn(
                "flex min-w-5 shrink-0 justify-center text-xs font-normal text-muted-foreground tabular-nums",
                hiddenUnderRowAction,
              )}
            >
              {look === null ? (
                <>
                  {members.length}
                  <span className="sr-only">{members.length === 1 ? " Thread" : " Threads"}</span>
                </>
              ) : (
                <>
                  <StandingIcon look={look} />
                  <span className="sr-only">{look.label}</span>
                </>
              )}
            </span>
          </CollapsibleTrigger>
          <MenuTrigger
            render={
              <Button
                data-row-action
                variant="ghost"
                size="icon-xs"
                aria-label={`Actions for the group ${name}`}
                className="absolute top-1 right-1 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
              />
            }
          >
            <Ellipsis aria-hidden />
          </MenuTrigger>
        </MenuContextTrigger>
        <MenuContent aria-label="Group actions">
          <MenuItem value="rename" onSelect={() => askGroup({ rename: { id, name } })}>
            <Pencil aria-hidden className="size-4" />
            Rename group
          </MenuItem>
          <MenuItem
            value="settle"
            onSelect={() => {
              for (const member of members)
                void (settled ? bringBackThread : settleThread)(registry, member)
            }}
          >
            {settled ? (
              <Undo2 aria-hidden className="size-4" />
            ) : (
              <Check aria-hidden className="size-4" />
            )}
            {settled ? "Bring back group" : "Settle group"}
          </MenuItem>
          <MenuItem value="ungroup" onSelect={() => void ungroupThreads(registry, group)}>
            <FolderMinus aria-hidden className="size-4" />
            Ungroup Threads
          </MenuItem>
          {settled && <RemoveThreadsItem threads={members} />}
        </MenuContent>
      </Menu>
      {open && <GroupMembers group={group} settled={settled} />}
    </Collapsible>
  )
}

function GroupMembers(props: { group: GroupedThreads; settled: boolean }) {
  const { group, settled } = props
  const { name, members } = group
  const { list, rows } = useThreadWindow(members, startedKind)

  const showsRepository =
    new Set(members.map((member) => repositoryName(workplaceOf(member)))).size > 1

  return (
    <CollapsibleContent
      render={<ul ref={list} />}
      aria-label={`Threads in ${name}`}
      className="flex flex-col gap-0.5 pt-0.5"
    >
      {rows.map(({ thread, ...position }) => (
        <GroupedRow
          {...position}
          key={thread.id}
          thread={thread}
          settled={settled}
          showsRepository={showsRepository}
        />
      ))}
    </CollapsibleContent>
  )
}

const GroupedRow = memo(function GroupedRow(
  props: ThreadPosition & { thread: Thread; settled: boolean; showsRepository: boolean },
) {
  const { thread, settled, showsRepository, ...position } = props

  return (
    <CompactThreadRow
      {...position}
      thread={thread}
      homeThreadId={thread.id}
      {...(settled && { settled: [thread] })}
      {...(showsRepository && { repository: repositoryName(workplaceOf(thread)) })}
      className="ml-6"
      connector={<Connector last={props.index === props.size - 1} />}
      action={settled ? <BringBackButton thread={thread} /> : <SettleButton thread={thread} />}
    />
  )
})

function Connector(props: { last: boolean }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute -top-0.5 bottom-0 left-3.5 w-2.5 opacity-25"
    >
      {!props.last && <span className="absolute inset-y-0 left-0 border-l border-foreground" />}
      <span className="absolute top-0 left-0 h-4.5 w-full rounded-bl-sm border-b border-l border-foreground" />
    </span>
  )
}
