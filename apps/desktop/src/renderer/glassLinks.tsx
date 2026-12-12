import { Link } from "@tanstack/react-router"
import type { Nodes, Root } from "mdast"
import { createContext, type ReactNode, use } from "react"
import { Button } from "@/components/ui/button"
import { childrenOf } from "./ThreadFiles"

export const IssueLinks = createContext<((number: number) => void) | null>(null)

const WRITTEN = /^glass:\/\/(issue|thread)\/([^/?#\s]+)$/

const RENDERED = /^\/glass-link\/(issue|thread)\/(.+)$/

const rewrite = (node: Nodes) => {
  if (node.type === "link") {
    const [, kind, ref] = WRITTEN.exec(node.url) ?? []

    if (kind !== undefined && ref !== undefined) node.url = `/glass-link/${kind}/${ref}`
  }

  for (const child of childrenOf(node)) rewrite(child)
}

export const remarkGlassLinks = () => (tree: Root) => rewrite(tree)

export type GlassLinkTarget =
  | { readonly kind: "thread"; readonly threadId: string }
  | { readonly kind: "issue"; readonly number: number }

export const glassLinkOf = (href: string | undefined): GlassLinkTarget | null => {
  const [, kind, ref = ""] = (href === undefined ? null : RENDERED.exec(href)) ?? []

  if (kind === "thread") return { kind, threadId: ref }

  return kind === "issue" && /^\d+$/.test(ref) ? { kind, number: Number(ref) } : null
}

export function GlassLink(props: {
  link: GlassLinkTarget
  className: string
  children: ReactNode
}) {
  const { link } = props
  const openIssue = use(IssueLinks)

  if (link.kind === "thread")
    return (
      <Link
        to="/threads/$threadId"
        params={{ threadId: link.threadId }}
        className={props.className}
      >
        {props.children}
      </Link>
    )

  if (openIssue === null) return props.children

  return (
    <Button variant="bare" className={props.className} onClick={() => openIssue(link.number)}>
      {props.children}
    </Button>
  )
}
