import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar"
import { createTooltipController, type TooltipController } from "@ui-sdk/react/tooltip"
import { cn } from "cn"
import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { useMessageScroller, useMessageScrollerVisibility } from "@/components/ui/message-scroller"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { firstParagraph } from "./firstParagraph"
import { plural } from "./plural"

export type RailTurn = {
  id: string
  label: string
  reply: string | null
  ending: ReactNode
  endingKey: string
}

const magnified = ["scale-x-100", "scale-x-[0.667]", "scale-x-[0.417]"]

const sameRailTurns = (a: ReadonlyArray<RailTurn>, b: ReadonlyArray<RailTurn>) =>
  a.length === b.length &&
  a.every(
    (turn, index) =>
      turn.id === b[index]?.id &&
      turn.label === b[index]?.label &&
      turn.reply === b[index]?.reply &&
      turn.endingKey === b[index]?.endingKey,
  )

const RailTick = memo(function RailTick(props: {
  id: string
  label: string
  index: number
  current: boolean
  visible: boolean
  active: boolean
  scale: string
  preview: TooltipController<number>
  onSelect: (id: string) => void
  onShow: (id: string) => void
}) {
  return (
    <ToolbarButton
      render={<TooltipTrigger controller={props.preview} />}
      aria-label={`Turn ${props.index + 1}: ${props.label}`}
      aria-current={props.current}
      data-visible={props.visible ? "" : undefined}
      data-active={props.active ? "" : undefined}
      className="group relative flex min-h-0 w-6 shrink basis-2 items-center outline-none"
      onClick={() => props.onSelect(props.id)}
      onPointerEnter={() => props.onShow(props.id)}
      onFocus={() => props.onShow(props.id)}
    >
      <span
        className={cn(
          "relative h-0.5 w-6 origin-left rounded-full bg-muted-foreground/25 transition-transform duration-150 ease-out after:absolute after:inset-0 after:rounded-full after:bg-foreground/55 after:opacity-0 after:transition-opacity after:duration-150 group-data-active:bg-muted-foreground/60 group-data-visible:after:opacity-100 group-aria-[current=true]:after:bg-foreground group-aria-[current=true]:after:opacity-100 motion-reduce:transition-none motion-reduce:after:transition-none",
          props.scale,
        )}
      />
    </ToolbarButton>
  )
})

export const TurnRail = memo(
  function TurnRail(props: {
    turns: ReadonlyArray<RailTurn>
    earlierTurns: number
    onShowEarlier: () => void
  }) {
    const { currentAnchorId, visibleMessageIds } = useMessageScrollerVisibility()
    const { scrollToMessage } = useMessageScroller()
    const [active, setActive] = useState<string | null>(null)
    const [preview] = useState(() => createTooltipController<number>())
    const [previewed, setPreviewed] = useState<string | null>(null)
    const shown = props.turns.find((turn) => turn.id === previewed)
    const reply = shown?.reply
    const previewText = useMemo(() => (reply ? firstParagraph(reply) || reply : null), [reply])
    const activeIndex = props.turns.findIndex((turn) => turn.id === active)

    const show = useCallback((id: string) => {
      setActive(id)
      setPreviewed(id)
    }, [])

    const rail = useRef<HTMLDivElement>(null)
    const ticks = useRef<HTMLDivElement>(null)
    const earlier = plural(props.earlierTurns, "earlier Turn")

    useCenteredOnWindow(rail, ticks)

    return (
      <div ref={rail} className="absolute inset-y-4 left-3 z-10 flex w-6 flex-col justify-center">
        <Toolbar
          ref={ticks}
          aria-label="Turns"
          orientation="vertical"
          loop={false}
          className="flex max-h-80 min-h-0 flex-col"
          onPointerLeave={() => setActive(null)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setActive(null)
          }}
        >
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
            <RailTick
              key={turn.id}
              id={turn.id}
              label={turn.label}
              index={index}
              current={turn.id === currentAnchorId}
              visible={visibleMessageIds.includes(turn.id)}
              active={turn.id === active}
              scale={
                (activeIndex === -1 ? undefined : magnified[Math.abs(index - activeIndex)]) ??
                "scale-x-[0.333]"
              }
              preview={preview}
              onSelect={scrollToMessage}
              onShow={show}
            />
          ))}
          <Tooltip controller={preview} delay={0}>
            <TooltipContent
              data-agent-hidden
              side="right"
              arrow={false}
              className="w-80 max-w-80 flex-col items-stretch gap-1 rounded-xl p-3 text-sm shadow-xl"
            >
              {shown !== undefined && (
                <>
                  <span className="truncate font-medium">{shown.label}</span>
                  {previewText !== null && (
                    <span className="line-clamp-3 text-muted-foreground">{previewText}</span>
                  )}
                  <span className="text-xs text-muted-foreground">{shown.ending}</span>
                </>
              )}
            </TooltipContent>
          </Tooltip>
        </Toolbar>
      </div>
    )
  },
  (before, after) =>
    before.earlierTurns === after.earlierTurns &&
    before.onShowEarlier === after.onShowEarlier &&
    sameRailTurns(before.turns, after.turns),
)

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
