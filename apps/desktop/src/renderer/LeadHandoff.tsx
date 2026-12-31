import { useAtomValue } from "@effect/atom-react"
import type { Image } from "@glass/contracts"
import { cn } from "cn"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ChevronRight } from "lucide-react"
import { use } from "react"
import { useHoldScrollPosition } from "@/components/message-scroller"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { TranscriptThread } from "./artifactView"
import { leadTint, Mark } from "./leadMark"
import { threadsAtom } from "./threadsArea"
import { AgentMessageBody, agentMessagePreview } from "./TurnParts"

export function LeadHandoff(props: {
  leadName: string
  message: string
  images: ReadonlyArray<Image>
}) {
  const { message, images } = props
  const startedBy = use(TranscriptThread)?.startedBy
  const threads = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const starter = threads.find(({ id }) => id === startedBy)
  const lead = starter?.lead ?? null
  const holdScrollPosition = useHoldScrollPosition()
  const preview = agentMessagePreview(message, images)
  const name = starter?.name ?? props.leadName

  return (
    <div className="flex min-w-0 flex-col items-end gap-1.5">
      <div
        aria-hidden
        className="flex max-w-4/5 items-center gap-1.5 text-xs text-muted-foreground"
      >
        {lead !== null && <Mark lead={lead} className="size-4" />}
        <span className="truncate">{name}</span>
      </div>
      <Collapsible
        className={cn(
          "relative max-w-4/5 min-w-0 rounded-xl text-sm leading-relaxed",
          lead === null ? "bg-muted" : leadTint(lead),
        )}
        onOpenChange={holdScrollPosition}
      >
        <CollapsibleTrigger className="group/handoff flex max-w-full cursor-pointer gap-2 rounded-xl px-3 py-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:absolute aria-expanded:top-0 aria-expanded:right-0 aria-expanded:pl-2">
          <span className="sr-only">From {name}</span>
          {preview !== "" && (
            <span className="line-clamp-3 min-w-0 wrap-anywhere group-aria-expanded/handoff:hidden">
              {preview}
            </span>
          )}
          <ChevronRight
            aria-hidden
            className="mt-0.75 size-4 shrink-0 text-muted-foreground transition-[rotate,color] duration-150 ease-out group-hover/handoff:text-foreground group-aria-expanded/handoff:rotate-90 motion-reduce:transition-none"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="flex flex-col gap-2.5 py-2 pr-9 pl-3 wrap-break-word">
            <AgentMessageBody message={message} images={images} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
