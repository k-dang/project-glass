import type { ReactNode, Ref } from "react"

export function ChatArea(props: {
  ref?: Ref<HTMLDivElement>
  detailsOpen: boolean
  children: ReactNode
}) {
  return (
    <div
      ref={props.ref}
      data-details={props.detailsOpen ? "open" : "closed"}
      className="@container/chat relative flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {props.children}
    </div>
  )
}
