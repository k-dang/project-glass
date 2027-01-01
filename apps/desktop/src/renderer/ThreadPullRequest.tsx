import { useAtomValue } from "@effect/atom-react"
import type { ThreadPullRequest, ThreadPullRequestState, PullRequestRef } from "@glass/contracts"
import { useNavigate } from "@tanstack/react-router"
import { mergeProps } from "@ui-sdk/react/primitive"
import { cn } from "cn"
import { Array as Arr, Equal, Match, Predicate, Result } from "effect"
import { ChevronDown, ChevronUp } from "lucide-react"
import { type ComponentProps, createContext, type ReactNode, use, useState } from "react"
import { Atom } from "effect/reactivity"
import { buttonVariants } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { usePreloadOnHover } from "./preloadPullRequest"
import { checksLabels, closedLabel, mergedLabel, StatusIcon, type StatusLabel } from "./status"
import { pullRequestsOfThreadAtom } from "./threadsArea"

export const PullRequestPanes = createContext<((pullRequest: PullRequestRef) => void) | null>(null)

export const useOpenPullRequest = () => {
  const navigate = useNavigate()
  const openPane = use(PullRequestPanes)

  return (pullRequest: PullRequestRef) =>
    openPane === null
      ? void navigate({ to: "/reviews/$owner/$repo/$number", params: pullRequest })
      : openPane(pullRequest)
}

const threadPullRequestsOfAtom = Atom.family((threadId: string) =>
  Atom.make((get) => get(pullRequestsOfThreadAtom)(threadId)).pipe(
    Atom.withEquality(Arr.makeEquivalence(Equal.asEquivalence())),
  ),
)

export const useThreadPullRequests = (threadId: string) =>
  useAtomValue(threadPullRequestsOfAtom(threadId))

export const isOpen = ({ state }: { state: ThreadPullRequestState | null }) =>
  state !== null && Predicate.isTagged(state, "Open")

export const currentPullRequest = (pullRequests: ReadonlyArray<ThreadPullRequest>) =>
  pullRequests.findLast(isOpen) ?? pullRequests.at(-1)

const pullRequestStatus = (state: ThreadPullRequestState): StatusLabel =>
  Match.valueTags(state, {
    Open: ({ checks }) => ({
      ...checksLabels[checks],
      label: `checks ${checksLabels[checks].label.toLowerCase()}`,
    }),
    Merged: () => ({ ...mergedLabel, label: "merged" }),
    Closed: () => ({ ...closedLabel, label: "closed" }),
  })

export const pullRequestLabel = (
  { ref, state }: ThreadPullRequest,
  others = 0,
  name = `#${ref.number}`,
) => `PR ${name}, ${pullRequestStatus(state).label}${others === 0 ? "" : `, and ${others} more`}`

const capCentered = "[text-box:trim-both_cap_alphabetic]"

export function PullRequestStatusIcon(props: { state: ThreadPullRequestState; className: string }) {
  return <StatusIcon status={pullRequestStatus(props.state)} className={props.className} />
}

export function PullRequestLink({
  href,
  pullRequest,
  onClick,
  children,
  ...props
}: ComponentProps<"a"> & { href: string; pullRequest: PullRequestRef }) {
  const openPullRequest = useOpenPullRequest()
  const preloadOnHover = usePreloadOnHover(pullRequest)
  const linkProps: ComponentProps<"a"> = mergeProps(props, preloadOnHover)

  return (
    <a
      {...linkProps}
      href={href}
      rel="noreferrer"
      target="_blank"
      onClick={(event) => {
        onClick?.(event)

        const opensInBrowser = event.metaKey || event.ctrlKey

        if (opensInBrowser) return

        event.preventDefault()
        openPullRequest(pullRequest)
      }}
    >
      {children}
    </a>
  )
}

export function ThreadPullRequestLink(props: { pullRequest: ThreadPullRequest }) {
  const { pullRequest } = props

  return (
    <PullRequestLink
      href={pullRequest.url}
      pullRequest={pullRequest.ref}
      aria-label={`Open ${pullRequestLabel(pullRequest)}`}
      className={cn(
        buttonVariants({ variant: "ghost", size: "sm" }),
        "shrink-0 gap-1.5 tabular-nums",
      )}
    >
      <PullRequestStatusIcon state={pullRequest.state} className="size-3.5" />
      <span aria-hidden className={capCentered}>
        #{pullRequest.ref.number}
      </span>
    </PullRequestLink>
  )
}

export function FoldedPullRequests(props: {
  pullRequests: ReadonlyArray<ThreadPullRequest>
  row: (pullRequest: ThreadPullRequest) => ReactNode
  toggleClassName: string
}) {
  const [showsAll, setShowsAll] = useState(false)
  const current = currentPullRequest(props.pullRequests)

  const [shown, folded] = Arr.partition(props.pullRequests, (pullRequest) =>
    isOpen(pullRequest) || pullRequest === current
      ? Result.succeed(pullRequest)
      : Result.fail(pullRequest),
  )

  return (
    <>
      {shown.map(props.row)}
      {folded.length > 0 && (
        <Collapsible open={showsAll} onOpenChange={setShowsAll}>
          <CollapsibleContent>{folded.map(props.row)}</CollapsibleContent>
          <CollapsibleTrigger className={cn(props.toggleClassName, "text-muted-foreground")}>
            {showsAll ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
            {showsAll ? "Show less" : `Show ${folded.length} more`}
          </CollapsibleTrigger>
        </Collapsible>
      )}
    </>
  )
}

export function ThreadPullRequestBadge(props: {
  id?: string
  pullRequests: ReadonlyArray<ThreadPullRequest>
  nameOf?: (pullRequest: PullRequestRef) => string
}) {
  const current = currentPullRequest(props.pullRequests)

  if (current === undefined) return null

  const others = props.pullRequests.length - 1
  const name = props.nameOf?.(current.ref) ?? `#${current.ref.number}`

  return (
    <span
      id={props.id}
      className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums"
    >
      <PullRequestStatusIcon state={current.state} className="size-3" />
      <span aria-hidden className={capCentered}>
        {name}
        {others > 0 && ` +${others}`}
      </span>
      <span className="sr-only">{pullRequestLabel(current, others, name)}</span>
    </span>
  )
}
