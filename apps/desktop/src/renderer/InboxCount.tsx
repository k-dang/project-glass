import { useAtomValue } from "@effect/atom-react"
import { Option } from "effect"
import { inboxCountAtom } from "./inboxArea"

export function InboxHeadingCount() {
  const count = useAtomValue(inboxCountAtom)

  if (Option.isNone(count)) return null

  return <span className="font-normal text-muted-foreground">{count.value}</span>
}

export function InboxBadge(props: { id: string; count: number }) {
  return (
    <span
      id={props.id}
      className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium text-primary-foreground tabular-nums"
    >
      {props.count}
      <span className="sr-only"> waiting</span>
    </span>
  )
}
