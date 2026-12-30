import { RegistryContext, useAtomValue } from "@effect/atom-react"
import { Link } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import { Option } from "effect"
import type { Nodes, Root } from "mdast"
import { type ReactNode, use } from "react"
import { requestedPaneAtom } from "./sidePanelState"
import { childrenOf } from "./ThreadFiles"
import { leadPlaceAtom, leadThreadsAtom } from "./threadsArea"

const WRITTEN = /^glass:\/\/thread\/([^/?#\s]+)$/

const RENDERED = /^\/glass-link\/thread\/(.+)$/

const rewrite = (node: Nodes) => {
  if (node.type === "link") {
    const [, threadId] = WRITTEN.exec(node.url) ?? []

    if (threadId !== undefined) node.url = `/glass-link/thread/${threadId}`
  }

  for (const child of childrenOf(node)) rewrite(child)
}

export const remarkGlassLinks = () => (tree: Root) => rewrite(tree)

export const threadLinkedBy = (href: string | undefined): string | null =>
  (href === undefined ? null : RENDERED.exec(href))?.[1] ?? null

export function ThreadLink(props: { threadId: string; className: string; children: ReactNode }) {
  const { threadId, className, children } = props
  const registry = use(RegistryContext)

  const savedBy = useAtomValue(
    leadThreadsAtom,
    (all) =>
      Option.getOrUndefined(AsyncResult.value(all))?.find(
        ({ id, unstarted }) => id === threadId && unstarted !== null,
      )?.leadId,
  )

  const showNotStarted = (leadId: string) => {
    registry.set(leadPlaceAtom(leadId), { page: "threads", notStarted: threadId })
    registry.set(requestedPaneAtom(leadId), { kind: "lead" })
  }

  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: savedBy ?? threadId }}
      className={className}
      onClick={() => savedBy !== undefined && showNotStarted(savedBy)}
    >
      {children}
    </Link>
  )
}
