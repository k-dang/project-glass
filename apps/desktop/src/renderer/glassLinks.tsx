import { Link } from "@tanstack/react-router"
import type { Nodes, Root } from "mdast"
import { createContext, type ReactNode, use } from "react"
import { Button } from "@/components/ui/button"
import { childrenOf } from "./ThreadFiles"

export const NotStartedLinks = createContext<(threadId: string) => (() => void) | null>(() => null)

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
  const openNotStarted = use(NotStartedLinks)(threadId)

  return openNotStarted === null ? (
    <Link to="/threads/$threadId" params={{ threadId }} className={className}>
      {children}
    </Link>
  ) : (
    <Button variant="bare" className={className} onClick={openNotStarted}>
      {children}
    </Button>
  )
}
