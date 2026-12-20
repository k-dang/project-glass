import { useAtom, useAtomValue } from "@effect/atom-react"
import { harnessDefinitions, type Swarm, type SwarmMember, type Thread } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { ChevronRight, MessagesSquare, Network, RotateCw, ScrollText } from "lucide-react"
import { useId } from "react"
import { useHoldScrollPosition } from "@/components/message-scroller"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Toggle } from "@/components/ui/toggle"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { ProblemAlert } from "./ProblemAlert"
import { settledProblem } from "./problems"
import { activeLookOf, finishedLook, StandingIcon, standingsAtom } from "./standing"
import { dismissMemberAtom, joined, peerName, retrySwarmAtom } from "./swarmArea"
import { AddAgent, PeerModel, RecruitActions } from "./SwarmRecruit"
import { SharedPlan } from "./SharedPlan"

const states = {
  proposed: "Awaiting approval",
  invited: "Starting",
  left: "Left",
  failed: "Failed to join",
  declined: "Declined",
}

function Member({
  member,
  dismiss,
  thread,
  swarm,
}: {
  dismiss: (() => void) | undefined
  member: SwarmMember
  thread: Thread | undefined
  swarm: Swarm
}) {
  const live = useAtomValue(standingsAtom, (standing) => activeLookOf(standing(member.threadId)))
  const description = useId()
  const look = member.state === "joined" ? (live ?? finishedLook) : live

  const label =
    member.state === "joined"
      ? look?.label
      : [states[member.state], live?.label].filter(Boolean).join(" · ")

  const inviter = member.invitedBy === null ? null : peerName(swarm, member.invitedBy)
  const proposed = member.state === "proposed"

  const info = (
    <>
      <AgentHarnessIcon harness={member.harness} className="size-4 shrink-0" />
      <span id={description} className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="shrink-0 font-medium">{member.name}</span>
        <PeerModel member={member} />
        {member.doing && (
          <span className="truncate text-xs text-muted-foreground" title={member.doing}>
            <span aria-hidden>· </span>
            {member.doing}
          </span>
        )}
      </span>
      <span
        className={cn(
          "flex shrink-0 items-center gap-1 text-xs text-muted-foreground",
          look?.tone,
          member.state === "failed" && "text-destructive",
          proposed && "text-modified",
        )}
      >
        {look && <StandingIcon look={look} />}
        {label}
      </span>
    </>
  )

  const row = "flex min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-sm"

  return (
    <li className="min-w-0">
      <div className="flex items-center">
        <div className="min-w-0 flex-1">
          {thread ? (
            <Link
              to="/threads/$threadId"
              params={{ threadId: thread.id }}
              className={cn(
                row,
                "outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
              )}
              aria-describedby={description}
              aria-label={`Inspect ${member.name}${label ? ` · ${label}` : ""}`}
            >
              {info}
              <ChevronRight aria-hidden className="size-3.5 text-muted-foreground" />
            </Link>
          ) : (
            <div className={row}>{info}</div>
          )}
        </div>
        {swarm.on && member.state === "joined" && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Remove ${member.name}`}
            disabled={!dismiss}
            onClick={() => dismiss?.()}
          >
            Remove
          </Button>
        )}
      </div>
      {member.purpose !== null && (
        <div className="flex flex-wrap items-center gap-2 pr-2 pb-2 pl-9 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 basis-48 wrap-anywhere">
            {proposed
              ? `${inviter} wants to start a new ${harnessDefinitions[member.harness].name} agent. This can incur charges.`
              : inviter
                ? `Invited by ${inviter}`
                : "Added by you"}
            {member.purpose && (
              <span className="mt-1 block whitespace-pre-wrap text-foreground">
                {member.purpose}
              </span>
            )}
          </span>
          {proposed && <RecruitActions swarmId={swarm.id} member={member} enabled={swarm.on} />}
        </div>
      )}
      {member.problem && (
        <p className="pr-2 pb-2 pl-9 text-xs wrap-anywhere text-destructive">{member.problem}</p>
      )}
    </li>
  )
}

export function SwarmRoster({
  swarm,
  threads,
  chat,
  showChat,
  count,
}: {
  swarm: Swarm
  threads: ReadonlyMap<string, Thread>
  chat: boolean
  showChat: (open: boolean) => void
  count: number
}) {
  const holdPosition = useHoldScrollPosition()
  const [removed, dismiss] = useAtom(dismissMemberAtom(swarm.id), { mode: "promiseExit" })
  const removalProblem = settledProblem(removed, "Couldn’t remove agent")
  const [retried, retry] = useAtom(retrySwarmAtom(swarm.id), { mode: "promiseExit" })
  const problem = settledProblem(retried, "Couldn't retry the launch")

  const needsRetry =
    !swarm.prepared || swarm.members.some((m) => m.state === "failed" || m.state === "invited")

  const pending = swarm.members.filter((m) => m.state === "proposed").length
  const active = swarm.members.filter(joined).length

  return (
    <div className="rounded-xl border bg-card/60 p-1.5">
      <Collapsible defaultOpen onOpenChange={holdPosition}>
        <div className="flex flex-wrap items-center gap-1">
          <CollapsibleTrigger className="group flex flex-1 items-center gap-2 rounded-md px-2 py-2 text-xs font-medium hover:bg-accent">
            <Network aria-hidden className="size-4" />
            {active} joined
            {pending > 0 && <span className="text-modified">· {pending} awaiting approval</span>}
            <ChevronRight
              aria-hidden
              className="size-3.5 text-muted-foreground group-aria-expanded:rotate-90"
            />
          </CollapsibleTrigger>
          {swarm.on && needsRetry && (
            <Button
              size="sm"
              variant="outline"
              disabled={retried.waiting}
              onClick={() => void retry()}
            >
              <RotateCw aria-hidden />
              Retry launch
            </Button>
          )}
          <Toggle
            size="sm"
            aria-label="Peer conversation"
            pressed={chat}
            onPressedChange={showChat}
          >
            <MessagesSquare aria-hidden />
            Peer conversation{" "}
            <span className="min-w-[2ch] text-right text-muted-foreground tabular-nums">
              {count}
            </span>
          </Toggle>
        </div>
        <CollapsibleContent>
          <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1 text-xs text-muted-foreground">
            <span>
              {swarm.recruitment !== "ask" && swarm.recruitment !== "fixed"
                ? `Allow recruitment · ${swarm.members.filter((m) => m.state === "joined" || m.state === "left").length} launched · limit ${swarm.recruitment.limit}`
                : swarm.recruitment === "fixed"
                  ? "Fixed team"
                  : "Ask me before recruiting"}
            </span>
            {swarm.on && swarm.recruitment !== "fixed" && <AddAgent swarm={swarm} />}
          </div>
          <ul aria-label="Swarm members" className="divide-y divide-border/50">
            {swarm.members.map((member) => (
              <Member
                key={member.threadId}
                dismiss={removed.waiting ? undefined : () => void dismiss(member.threadId)}
                swarm={swarm}
                member={member}
                thread={threads.get(member.threadId)}
              />
            ))}
          </ul>
          {removalProblem && <ProblemAlert problem={removalProblem} />}
        </CollapsibleContent>
      </Collapsible>
      {problem && <ProblemAlert problem={problem} />}
      <Collapsible className="mt-1 border-t pt-1" onOpenChange={holdPosition}>
        <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium hover:bg-accent">
          <ScrollText aria-hidden className="size-4" />
          Shared plan
          <span className="font-normal text-muted-foreground">
            {swarm.planVersion ? `Version ${swarm.planVersion}` : "No proposal yet"}
          </span>
          <ChevronRight
            aria-hidden
            className="ml-auto size-3.5 text-muted-foreground group-aria-expanded:rotate-90"
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="p-2 text-sm wrap-anywhere">
          <SharedPlan swarm={swarm} />
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
