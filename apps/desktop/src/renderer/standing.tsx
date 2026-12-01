import { type InboxThread, type RequestPart, type ThreadPullRequest } from "@glass/contracts"
import { cn } from "cn"
import { Match, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  CircleCheck,
  CircleDashed,
  CircleHelp,
  GitPullRequest,
  type LucideIcon,
} from "lucide-react"
import { threadsInInboxAtom } from "./inboxArea"
import { mergedLabel, warningTone } from "./status"
import { threadPullRequestsAtom, workingThreadsAtom } from "./threadsArea"

interface Look {
  readonly label: string
  readonly icon: LucideIcon
  readonly tone: string
}

export type Standing = "waiting" | "working" | "merged" | "pullRequest" | "finished"

export const standingLooks: Record<Standing, Look> = {
  waiting: { label: "Waiting on you", icon: CircleHelp, tone: warningTone },
  working: { label: "Working", icon: CircleDashed, tone: "text-sky-600 dark:text-sky-400" },
  merged: { ...mergedLabel, label: "Merged" },
  pullRequest: { label: "PR open", icon: GitPullRequest, tone: "text-added" },
  finished: { label: "Finished", icon: CircleCheck, tone: "text-muted-foreground" },
}

const noIds: ReadonlySet<string> = new Set()

export const noPullRequests: ReadonlyMap<string, ThreadPullRequest> = new Map()

export const waitingRequests = (waiting: InboxThread | undefined): ReadonlyArray<RequestPart> =>
  waiting?.reasons.flatMap((reason) =>
    Predicate.isTagged(reason, "WaitingRequests") ? reason.requests : [],
  ) ?? []

export const standingsAtom = Atom.make((get) => {
  const waiting = get(threadsInInboxAtom)
  const working = Option.getOrElse(AsyncResult.value(get(workingThreadsAtom)), () => noIds)

  const pullRequests = Option.getOrElse(
    AsyncResult.value(get(threadPullRequestsAtom)),
    () => noPullRequests,
  )

  return (threadId: string): Standing => {
    if (waitingRequests(waiting.get(threadId)).length > 0) return "waiting"

    if (working.has(threadId)) return "working"

    const state = pullRequests.get(threadId)?.state

    return Match.value(state).pipe(
      Match.when(Predicate.isTagged("Merged"), () => "merged" as const),
      Match.when(Predicate.isTagged("Open"), () => "pullRequest" as const),
      Match.orElse(() => "finished" as const),
    )
  }
})

export function StandingIcon(props: { standing: Standing; className?: string }) {
  const { icon: Icon, tone } = standingLooks[props.standing]

  return (
    <Icon
      aria-hidden
      className={cn(
        "size-3.5 shrink-0",
        tone,
        props.standing === "working" &&
          "animate-spin [animation-duration:2.5s] motion-reduce:animate-none",
        props.className,
      )}
    />
  )
}
