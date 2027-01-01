import { cn } from "cn"
import { ChevronRight } from "lucide-react"
import { CollapsibleTrigger } from "@/components/ui/collapsible"

export function FoldedSectionTrigger(props: {
  name: string
  count: number | null
  hasAction?: boolean
}) {
  return (
    <CollapsibleTrigger className="group/trigger flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors duration-100 ease-out group-hover/section:bg-foreground/5 group-hover/section:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
      {props.name}
      <span
        className={cn(
          "ml-auto tabular-nums",
          props.hasAction && "group-hover/section:opacity-0 section-action-active:opacity-0",
        )}
      >
        {props.count}
      </span>
      <ChevronRight
        aria-hidden
        className="size-3.5 transition-transform duration-200 ease-out group-data-open/trigger:rotate-90 motion-reduce:transition-none"
      />
    </CollapsibleTrigger>
  )
}
