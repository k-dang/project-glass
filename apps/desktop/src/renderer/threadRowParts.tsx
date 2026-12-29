import { RegistryContext, useAtomValue } from "@effect/atom-react"
import { harnessDefinitions, type Thread } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { Check, type LucideIcon, Undo2 } from "lucide-react"
import { type ComponentProps, type ReactNode, useContext, useId } from "react"
import { Button } from "@/components/ui/button"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { Age } from "./age"
import { settle } from "./LeadSettling"
import { usePullRequestLabel } from "./pullRequestLabel"
import {
  activeLookOf,
  pullRequestsLook,
  StandingIcon,
  standingsAtom,
  waitingLook,
  workingLook,
} from "./standing"
import { EditableThreadName, ThreadMenuTrigger, useIsRenaming } from "./ThreadMenu"
import { ThreadPullRequestBadge, useThreadPullRequests } from "./ThreadPullRequest"
import { bringBackThread, placeIcons, placeNames } from "./threadsArea"
import { rowAttributes, type ThreadPosition } from "./threadSidebar"

const threadLink =
  "flex flex-col gap-0.5 rounded-lg px-2 py-2 outline-none group-hover/row:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:focus-visible:ring-0"

export function RowLink({
  thread,
  className,
  children,
  ...props
}: { thread: Thread; className: string; children: ReactNode } & Pick<
  ComponentProps<"a">,
  "aria-describedby" | "onClick" | "onKeyDown"
> & { "data-selected"?: true | undefined }) {
  if (useIsRenaming(thread.id))
    return <div className={cn(threadLink, "bg-accent", className)}>{children}</div>

  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: thread.id }}
      aria-label={thread.name}
      className={cn(threadLink, className)}
      {...props}
    >
      {children}
    </Link>
  )
}

export const hiddenUnderRowAction = "group-hover/row:opacity-0 row-action-focused:opacity-0"

function RowAction(props: {
  text: string
  threadName: string
  icon: LucideIcon
  onClick: () => void
}) {
  return (
    <div className="absolute top-1 right-0.5 rounded-md bg-accent opacity-0 group-hover/row:opacity-100 has-focus-visible:opacity-100">
      <Button
        data-row-action
        variant="ghost"
        size="xs"
        aria-label={`${props.text} ${props.threadName}`}
        onClick={props.onClick}
      >
        <props.icon data-icon="inline-start" aria-hidden />
        {props.text}
      </Button>
    </div>
  )
}

export function SettleButton(props: { thread: Thread }) {
  const registry = useContext(RegistryContext)

  return (
    <RowAction
      text="Settle"
      threadName={props.thread.name}
      icon={Check}
      onClick={() => void settle(registry, props.thread)}
    />
  )
}

export function BringBackButton(props: { thread: Thread }) {
  const registry = useContext(RegistryContext)

  return (
    <RowAction
      text="Bring back"
      threadName={props.thread.name}
      icon={Undo2}
      onClick={() => void bringBackThread(registry, props.thread)}
    />
  )
}

export function CompactThreadRow(
  props: ThreadPosition & {
    thread: Thread
    homeThreadId: string | null
    settled?: ReadonlyArray<Thread>
    repository?: string
    className: string
    connector?: ReactNode
    action: ReactNode
  },
) {
  const { thread } = props
  const pullRequests = useThreadPullRequests(thread.id)
  const nameOf = usePullRequestLabel(props.homeThreadId)
  const active = useAtomValue(standingsAtom, (standingOf) => activeLookOf(standingOf(thread.id)))
  const look = active ?? pullRequestsLook(pullRequests)
  const standingId = useId()
  const detailsId = useId()
  const PlaceIcon = placeIcons[thread.place._tag]
  const renaming = useIsRenaming(thread.id)

  return (
    <ThreadMenuTrigger
      thread={thread}
      settled={props.settled ?? null}
      render={<li {...rowAttributes(props, thread.id)} className="group/row relative" />}
    >
      <RowLink
        thread={thread}
        aria-describedby={`${standingId} ${detailsId}`}
        className={cn("min-w-0 py-1.5 text-xs text-muted-foreground", props.className)}
      >
        <span className="flex min-w-0 items-center gap-2">
          <EditableThreadName
            thread={thread}
            inputClassName="text-foreground"
            className={cn(
              "min-w-0 flex-1 overflow-hidden mask-r-from-90% text-sm whitespace-nowrap group-hover/row:text-foreground in-aria-[current=page]:text-foreground",
              active !== null && active !== workingLook && "font-medium text-foreground",
            )}
          />
          <span className={cn("flex shrink-0", !renaming && hiddenUnderRowAction)}>
            {active === null && <Age at={thread.createdAt} className="tabular-nums" />}
            <span
              id={standingId}
              className={cn(
                active === null ? "sr-only" : "status-label flex items-center gap-1 font-medium",
                look.tone,
              )}
            >
              {active !== null && <StandingIcon look={active} />}
              {look === waitingLook ? (
                <span>
                  Waiting<span className="sr-only"> on you</span>
                </span>
              ) : (
                look.label
              )}
            </span>
          </span>
        </span>
        <span id={detailsId} className="flex min-w-0 items-center gap-1.5">
          <PlaceIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="sr-only">{placeNames[thread.place._tag]}</span>
          <span className="min-w-0 flex-1 truncate">{props.repository} </span>
          <ThreadPullRequestBadge pullRequests={pullRequests} nameOf={nameOf} />
          <AgentHarnessIcon harness={thread.harness} className="size-3 shrink-0" />
          <span className="sr-only">{harnessDefinitions[thread.harness].name}</span>
        </span>
      </RowLink>
      {props.connector}
      {!renaming && props.action}
    </ThreadMenuTrigger>
  )
}
