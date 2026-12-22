import { useAtomValue } from "@effect/atom-react"
import type { ThreadPullRequest, ThreadPullRequestState, PullRequestRef } from "@glass/contracts"
import { useNavigate } from "@tanstack/react-router"
import { mergeProps } from "@ui-sdk/react/primitive"
import { cn } from "cn"
import { Equal, Match, Option } from "effect"
import { type ComponentProps, createContext, use } from "react"
import { AsyncResult, Atom } from "effect/reactivity"
import { buttonVariants } from "@/components/ui/button"
import { noPullRequests } from "./standing"
import { threadPullRequestsAtom } from "./threadsArea"
import { usePreloadOnHover } from "./preloadPullRequest"
import { checksLabels, closedLabel, mergedLabel, StatusIcon, type StatusLabel } from "./status"

export const PullRequestPanes = createContext<((pullRequest: PullRequestRef) => void) | null>(null)

export const useOpenPullRequest = () => {
  const navigate = useNavigate()
  const openPane = use(PullRequestPanes)

  return (pullRequest: PullRequestRef) =>
    openPane === null
      ? void navigate({ to: "/reviews/$owner/$repo/$number", params: pullRequest })
      : openPane(pullRequest)
}

const threadPullRequestAtom = Atom.family((threadId: string) =>
  Atom.make((get) =>
    Option.getOrUndefined(AsyncResult.value(get(threadPullRequestsAtom)))?.get(threadId),
  ).pipe(Atom.withEquality(Equal.equals)),
)

export const useThreadPullRequest = (threadId: string) =>
  useAtomValue(threadPullRequestAtom(threadId))

export const useThreadPullRequests = () =>
  Option.getOrElse(AsyncResult.value(useAtomValue(threadPullRequestsAtom)), () => noPullRequests)

const statusOf = (state: ThreadPullRequestState): StatusLabel =>
  Match.valueTags(state, {
    Open: ({ checks }) => ({
      ...checksLabels[checks],
      label: `checks ${checksLabels[checks].label.toLowerCase()}`,
    }),
    Merged: () => ({ ...mergedLabel, label: "merged" }),
    Closed: () => ({ ...closedLabel, label: "closed" }),
  })

const pullRequestLabel = ({ ref, state }: ThreadPullRequest, name = `#${ref.number}`) =>
  `PR ${name}, ${statusOf(state).label}`

const capCentered = "[text-box:trim-both_cap_alphabetic]"

export function PullRequestStatusIcon(props: { state: ThreadPullRequestState; className: string }) {
  return <StatusIcon status={statusOf(props.state)} className={props.className} />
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
      <span className={capCentered}>#{pullRequest.ref.number}</span>
    </PullRequestLink>
  )
}

export function ThreadPullRequestBadge(props: {
  id?: string
  pullRequest: ThreadPullRequest
  name?: string
}) {
  const { pullRequest, name = `#${pullRequest.ref.number}` } = props

  return (
    <span
      id={props.id}
      className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums"
    >
      <PullRequestStatusIcon state={pullRequest.state} className="size-3" />
      <span aria-hidden className={capCentered}>
        {name}
      </span>
      <span className="sr-only">{pullRequestLabel(pullRequest, name)}</span>
    </span>
  )
}
