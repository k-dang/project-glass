import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar"
import { cn } from "cn"
import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react"
import { useMessageScroller, useMessageScrollerVisibility } from "@/components/ui/message-scroller"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { plural } from "./plural"
import { besideThreadColumn } from "./threadColumn"

export const turnPeek = 16

export type RailTurn = {
  id: string
  label: string
  ending: ReactNode
  running: boolean
}

export function TurnRail(props: {
  turns: ReadonlyArray<RailTurn>
  earlierTurns: number
  onShowEarlier: () => void
}) {
  const { currentAnchorId, visibleMessageIds } = useMessageScrollerVisibility()
  const { scrollToMessage } = useMessageScroller()
  const rail = useRef<HTMLDivElement>(null)
  const ticks = useRef<HTMLDivElement>(null)
  const earlier = plural(props.earlierTurns, "earlier Turn")

  useCenteredOnWindow(rail, ticks)

  return (
    <div
      ref={rail}
      className={cn(besideThreadColumn, "absolute inset-y-4 z-10 flex w-4 flex-col justify-center")}
    >
      <Toolbar
        ref={ticks}
        aria-label="Turns"
        orientation="vertical"
        loop={false}
        className="flex min-h-0 flex-col"
      >
        {props.earlierTurns > 0 && (
          <Tooltip>
            <ToolbarButton
              render={<TooltipTrigger />}
              aria-label={`Show ${earlier}`}
              className="mb-1.5 flex h-3.5 w-4 shrink-0 items-center justify-start outline-none"
              onClick={props.onShowEarlier}
            >
              <span className="size-1.5 rounded-full border border-dashed border-muted-foreground" />
            </ToolbarButton>
            <TooltipContent side="right">{earlier} not loaded</TooltipContent>
          </Tooltip>
        )}
        {props.turns.map((turn, index) => (
          <Tooltip key={turn.id}>
            <ToolbarButton
              render={<TooltipTrigger />}
              aria-label={`Turn ${index + 1}: ${turn.label}`}
              aria-current={turn.id === currentAnchorId}
              data-visible={visibleMessageIds.includes(turn.id) ? "" : undefined}
              className="group flex min-h-0.5 shrink basis-3 items-center justify-start outline-none"
              onClick={() => scrollToMessage(turn.id, { scrollMargin: turnPeek })}
            >
              <span className="relative h-0.5 w-1.5 rounded-full bg-muted-foreground/35 transition-[width,background-color] duration-150 ease-out group-hover:w-4 group-hover:bg-primary group-focus-visible:w-4 group-focus-visible:bg-primary group-data-visible:w-2.5 group-data-visible:bg-muted-foreground group-aria-[current=true]:w-4 group-aria-[current=true]:bg-foreground motion-reduce:transition-none">
                {turn.running && (
                  <span className="absolute -top-0.5 -end-2 size-1.5 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
                )}
              </span>
            </ToolbarButton>
            <TooltipContent side="right" className="flex-col items-start gap-0.5">
              <span className="line-clamp-2">{turn.label}</span>
              <span className="opacity-70">{turn.ending}</span>
            </TooltipContent>
          </Tooltip>
        ))}
      </Toolbar>
    </div>
  )
}

function useCenteredOnWindow(
  rail: RefObject<HTMLElement | null>,
  ticks: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    const box = rail.current
    const group = ticks.current

    if (!box || !group) return undefined

    const resize = new ResizeObserver(() => {
      const { top, height } = box.getBoundingClientRect()
      const free = Math.max(0, (height - group.offsetHeight) / 2)
      const wanted = window.innerHeight / 2 - (top + height / 2)

      group.style.transform = `translateY(${Math.round(Math.min(free, Math.max(-free, wanted)))}px)`
    })

    resize.observe(box)
    resize.observe(group)

    return () => resize.disconnect()
  }, [rail, ticks])
}
