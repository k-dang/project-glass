import {
  Tooltip as TooltipPrimitive,
  TooltipArrow,
  TooltipContent as TooltipContentPrimitive,
  TooltipTrigger,
  type TooltipProps,
} from "@ui-sdk/react/tooltip"
import { cn } from "cn"
import { type ReactElement, type ReactNode, useState } from "react"
import type { Styled } from "./styled"

type ContentProps = Styled<typeof TooltipContentPrimitive, "children"> & {
  children?: ReactNode
  arrow?: boolean
}

function TooltipHint({
  children,
  content,
  side = "top",
  type,
}: {
  children: ReactElement<object>
  content: ReactNode
  side?: ContentProps["side"]
  type?: TooltipProps["type"]
}) {
  const [open, setOpen] = useState(false)

  return (
    <Tooltip
      {...(type && { type })}
      open={open}
      onOpenChange={(next, details) => {
        if (next && details.reason === "trigger-focus") details.cancel()
        else setOpen(next)
      }}
    >
      <TooltipTrigger
        render={children}
        // WARNING: ui-sdk 0.1.0-beta.2 keeps a hint open when the pointer leaves the page onto a window drag region; React reports that relatedTarget as window, so read the native one.
        onPointerLeave={(event) => {
          if (event.nativeEvent.relatedTarget === null) setOpen(false)
        }}
      />
      <TooltipContent side={side}>{content}</TooltipContent>
    </Tooltip>
  )
}

function Tooltip({ delay = 300, ...props }: TooltipProps) {
  return <TooltipPrimitive delay={delay} {...props} />
}

function TooltipContent({ className, children, arrow = true, ...props }: ContentProps) {
  return (
    <TooltipContentPrimitive
      // WARNING: ui-sdk 0.1.0-beta.2 leaves a tooltip shown when a press closes it as it opens at once, so a closed one that isn't animating out hides.
      className={cn(
        "data-closed:not-data-ending-style:hidden z-50 inline-flex w-fit max-w-xs origin-(--transform-origin) items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background has-data-[slot=kbd]:pr-1.5 popup-motion **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm",
        className,
      )}
      {...props}
    >
      {children}
      {arrow && (
        <TooltipArrow className="z-50 size-2.5 translate-y-[calc(-50%-2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground data-[side=bottom]:top-1 data-[side=left]:top-1/2! data-[side=left]:-right-1 data-[side=left]:-translate-y-1/2 data-[side=right]:top-1/2! data-[side=right]:-left-1 data-[side=right]:-translate-y-1/2 data-[side=top]:-bottom-2.5" />
      )}
    </TooltipContentPrimitive>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipHint }
