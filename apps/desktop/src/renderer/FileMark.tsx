import { cn } from "cn"
import type { LucideIcon } from "lucide-react"

export function FileMark(props: { icon: LucideIcon; className?: string; children: string }) {
  const Icon = props.icon

  return (
    <span
      className={cn("flex items-center gap-1 status-label", props.className)}
      title={props.children}
    >
      <Icon aria-hidden className="size-3" />
      <span className="@max-lg/diff:sr-only">{props.children}</span>
    </span>
  )
}
