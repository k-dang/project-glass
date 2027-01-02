import { useAtomValue } from "@effect/atom-react"
import type { Image } from "@glass/contracts"
import { cn } from "cn"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ChevronRight, ChevronUp } from "lucide-react"
import { use, useRef, useState } from "react"
import { useHoldScrollPosition } from "@/components/message-scroller"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  createCollapsibleController,
} from "@/components/ui/collapsible"
import { TranscriptThread } from "./artifactView"
import { leadTint, Mark } from "./leadMark"
import { threadsAtom } from "./threadsArea"
import { AgentMessageBody, agentMessagePreview } from "./TurnParts"
import { useKeepFoldInView } from "./useKeepFoldInView"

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
  const keepFoldInView = useKeepFoldInView()
  const [bubbleControl] = useState(createCollapsibleController)
  const handoffRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const preview = agentMessagePreview(message, images)
  const name = starter?.name ?? props.leadName

  const onOpenChange = (open: boolean) => {
    holdScrollPosition()
    const handoff = handoffRef.current
    const trigger = triggerRef.current

    if (open || !handoff || !trigger) return keepFoldInView.stop()

    keepFoldInView.follow(
      handoff,
      trigger.getBoundingClientRect().bottom - handoff.getBoundingClientRect().top,
    )
  }

  return (
    <div ref={handoffRef} className="flex min-w-0 flex-col items-end gap-1.5">
      <div
        aria-hidden
        className="flex max-w-4/5 items-center gap-1.5 text-xs text-muted-foreground"
      >
        {lead !== null && <Mark lead={lead} className="size-4" />}
        <span className="truncate">{name}</span>
      </div>
      <Collapsible
        controller={bubbleControl}
        className={cn(
          "isolate grid max-w-4/5 min-w-0 rounded-xl text-sm leading-relaxed *:col-start-1 *:row-start-1",
          lead === null ? "bg-muted" : leadTint(lead),
        )}
        onOpenChange={onOpenChange}
        onOpenChangeComplete={keepFoldInView.settle}
      >
        <CollapsibleTrigger
          ref={triggerRef}
          className="group/handoff z-10 flex min-w-0 cursor-pointer self-start rounded-xl pl-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:pointer-events-none aria-expanded:focus-visible:ring-0"
        >
          <span className="sr-only">From {name}</span>
          {preview !== "" && (
            <span className="my-2 line-clamp-3 min-w-0 wrap-anywhere transition-[opacity,visibility] duration-150 ease-out group-aria-expanded/handoff:invisible group-aria-expanded/handoff:opacity-0">
              {preview}
            </span>
          )}
          <span className="ml-auto shrink-0 self-start rounded-xl py-2 pr-3 pl-2 ring-ring/50 group-aria-expanded/handoff:pointer-events-auto group-aria-expanded/handoff:group-focus-visible/handoff:ring-3">
            <ChevronRight
              aria-hidden
              className="mt-0.75 size-4 text-muted-foreground transition-[rotate,color] duration-150 ease-out group-hover/handoff:text-foreground group-aria-expanded/handoff:rotate-90 motion-reduce:transition-none"
            />
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent className="relative h-(--collapsible-panel-height) min-w-0 overflow-hidden transition-[height] duration-200 ease-out data-ending-style:h-0 data-starting-style:h-0 motion-reduce:transition-none">
          <div className="flex flex-col gap-2.5 py-2 pr-9 pl-3 wrap-break-word">
            <AgentMessageBody message={message} images={images} />
          </div>
          <Button
            variant="bare"
            onClick={() => bubbleControl.close()}
            className="flex w-full cursor-pointer items-center gap-1 rounded-b-xl px-3 pt-1.5 pb-2.5 text-xs text-muted-foreground outline-none transition-colors duration-150 ease-out hover:bg-foreground/5 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
          >
            <ChevronUp aria-hidden className="size-3.5" />
            Show less
          </Button>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
