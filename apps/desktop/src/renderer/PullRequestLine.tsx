import type { PullRequestRef } from "@glass/contracts"
import { cn } from "cn"
import type { ReactNode } from "react"
import { leadRow } from "./Leads"
import { StatusIcon, type StatusLabel } from "./status"
import { PullRequestLink } from "./ThreadPullRequest"

export function TwoLines(props: { title: string; tone?: string | undefined; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate font-medium">{props.title}</span>
      <span className={cn("truncate text-xs text-muted-foreground", props.tone)}>
        {props.children}
      </span>
    </span>
  )
}

export function PullRequestLine(props: {
  href: string
  pullRequest: PullRequestRef
  title: string
  status: StatusLabel
  name: string
  tone?: string | undefined
  onClick?: () => void
}) {
  const { title, status, name } = props

  return (
    <PullRequestLink
      href={props.href}
      pullRequest={props.pullRequest}
      onClick={props.onClick}
      aria-label={`${name} ${title}, ${status.label}`}
      className={cn(leadRow, "items-start")}
    >
      <StatusIcon status={status} className="mt-0.5 size-3.5 shrink-0" />
      <TwoLines title={title} tone={props.tone}>
        {status.label}
      </TwoLines>
      <span className="shrink-0 text-xs/5 text-muted-foreground tabular-nums">{name}</span>
    </PullRequestLink>
  )
}
