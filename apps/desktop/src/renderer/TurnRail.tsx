import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar"
import { createTooltipController } from "@ui-sdk/react/tooltip"
import { cn } from "cn"
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react"
import { useMessageScroller, useMessageScrollerVisibility } from "@/components/ui/message-scroller"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { plural } from "./plural"
import { besideThreadColumn } from "./threadColumn"

export const turnPeek = 16

export type RailTurn = {
  id: string
  label: string
  reply: string | null
  ending: ReactNode
  running: boolean
}

const magnified = ["scale-x-100", "scale-x-[0.667]", "scale-x-[0.417]"]

export function TurnRail(props: {
  turns: ReadonlyArray<RailTurn>
  earlierTurns: number
  onShowEarlier: () => void
}) {
  const { currentAnchorId, visibleMessageIds } = useMessageScrollerVisibility()
  const { scrollToMessage } = useMessageScroller()
  const [active, setActive] = useState<number | null>(null)
  const [preview] = useState(() => createTooltipController<number>())
  const [previewed, setPreviewed] = useState<number | null>(null)
  const shown = previewed === null ? undefined : props.turns[previewed]

  const show = (index: number) => {
    setActive(index)
    setPreviewed(index)
  }

  const rail = useRef<HTMLDivElement>(null)
  const ticks = useRef<HTMLDivElement>(null)
  const earlier = plural(props.earlierTurns, "earlier Turn")

  useCenteredOnWindow(rail, ticks)

  return (
    <div
      ref={rail}
      className={cn(besideThreadColumn, "absolute inset-y-4 z-10 flex w-6 flex-col justify-center")}
    >
      <Toolbar
        ref={ticks}
        aria-label="Turns"
        orientation="vertical"
        loop={false}
        className="relative flex min-h-0 flex-col"
        onPointerLeave={() => setActive(null)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setActive(null)
        }}
      >
        <span aria-hidden className="absolute inset-y-0 left-3 w-px bg-border/15" />
        {props.earlierTurns > 0 && (
          <Tooltip delay={0}>
            <ToolbarButton
              render={<TooltipTrigger />}
              aria-label={`Show ${earlier}`}
              className="mb-1.5 flex h-3.5 w-6 shrink-0 items-center outline-none"
              onClick={props.onShowEarlier}
            >
              <span className="size-1.5 rounded-full border border-dashed border-muted-foreground" />
            </ToolbarButton>
            <TooltipContent side="right">{earlier} not loaded</TooltipContent>
          </Tooltip>
        )}
        {props.turns.map((turn, index) => (
          <ToolbarButton
            key={turn.id}
            render={<TooltipTrigger controller={preview} />}
            aria-label={`Turn ${index + 1}: ${turn.label}`}
            aria-current={turn.id === currentAnchorId}
            data-visible={visibleMessageIds.includes(turn.id) ? "" : undefined}
            data-active={index === active ? "" : undefined}
            className="group relative flex min-h-0.5 w-6 shrink basis-2 items-center outline-none"
            onClick={() => scrollToMessage(turn.id, { scrollMargin: turnPeek })}
            onPointerEnter={() => show(index)}
            onFocus={() => show(index)}
          >
            <span
              className={cn(
                "relative h-0.5 w-6 origin-left rounded-full bg-muted-foreground/25 transition-transform duration-150 ease-out after:absolute after:inset-0 after:rounded-full after:bg-foreground/55 after:opacity-0 after:transition-opacity after:duration-150 group-data-active:bg-muted-foreground/60 group-data-visible:after:opacity-100 group-aria-[current=true]:after:bg-foreground group-aria-[current=true]:after:opacity-100 motion-reduce:transition-none motion-reduce:after:transition-none",
                (active === null ? undefined : magnified[Math.abs(index - active)]) ??
                  "scale-x-[0.333]",
              )}
            />
            {turn.running && (
              <span className="absolute -left-2 size-1.5 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
            )}
          </ToolbarButton>
        ))}
        <Tooltip controller={preview} delay={0}>
          <TooltipContent
            data-agent-hidden
            side="right"
            arrow={false}
            className="w-80 max-w-80 flex-col items-stretch gap-1 rounded-xl bg-popover p-3 text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/10"
          >
            {shown !== undefined && (
              <>
                <span className="truncate font-medium">{shown.label}</span>
                {shown.reply !== null && (
                  <span className="line-clamp-3 text-muted-foreground">{shown.reply}</span>
                )}
                <span className="text-xs text-muted-foreground">{shown.ending}</span>
              </>
            )}
          </TooltipContent>
        </Tooltip>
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
