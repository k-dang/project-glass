import {
  Tooltip as TooltipPrimitive,
  TooltipArrow,
  TooltipContent as TooltipContentPrimitive,
  TooltipTrigger,
  type TooltipProps,
} from "@ui-sdk/react/tooltip"
import { cn } from "cn"
import { type PointerEvent, type ReactElement, type ReactNode, useState } from "react"
import { Kbd } from "./kbd"
import type { Styled } from "./styled"

type ContentProps = Styled<typeof TooltipContentPrimitive, "children"> & {
  children?: ReactNode
  arrow?: boolean
}

function TooltipHint({
  children,
  content,
  shortcut,
  side = "top",
  type,
}: {
  children: ReactElement<object>
  content: ReactNode
  shortcut?: string
  side?: ContentProps["side"]
  type?: TooltipProps["type"]
}) {
  const [open, setOpen] = useState(false)

  const closeOnPageExit = (event: PointerEvent) => {
    if (event.nativeEvent.relatedTarget === null) setOpen(false)
  }

  return (
    <Tooltip
      {...(type && { type })}
      open={open}
      onOpenChange={(next, details) => {
        if (next && details.reason === "trigger-focus") details.cancel()
        else setOpen(next)
      }}
    >
      <TooltipTrigger render={children} onPointerLeave={closeOnPageExit} />
      <TooltipContent side={side} onPointerLeave={closeOnPageExit}>
        {content}
        {shortcut && <Kbd aria-hidden>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  )
}

function Tooltip({ delay = 300, ...props }: TooltipProps) {
  return <TooltipPrimitive delay={delay} {...props} />
}

function TooltipContent({ className, children, arrow = true, ...props }: ContentProps) {
  return (
    <TooltipContentPrimitive
      className={cn(
        "data-closed:not-data-ending-style:hidden z-50 inline-flex w-fit max-w-xs origin-(--transform-origin) items-center gap-1.5 rounded-md bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10 has-data-[slot=kbd]:pr-1.5 popup-motion **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm",
        className,
      )}
      {...props}
    >
      {children}
      {arrow && (
        <TooltipArrow className="z-50 size-2 -translate-y-1/2 rotate-45 border-foreground/10 bg-popover data-[side=bottom]:top-0 data-[side=bottom]:border-t data-[side=bottom]:border-l data-[side=left]:top-1/2! data-[side=left]:-right-1 data-[side=left]:border-t data-[side=left]:border-r data-[side=right]:top-1/2! data-[side=right]:-left-1 data-[side=right]:border-b data-[side=right]:border-l data-[side=top]:-bottom-2 data-[side=top]:border-r data-[side=top]:border-b" />
      )}
    </TooltipContentPrimitive>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipHint }
