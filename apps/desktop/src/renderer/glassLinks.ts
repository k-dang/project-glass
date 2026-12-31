import type { Nodes, Root } from "mdast"
import { childrenOf } from "./ThreadFiles"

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
