import { HoverCardContent as HoverCardContentPrimitive } from "@ui-sdk/react/hover-card"
import { cn } from "cn"
import type { Styled } from "@/components/ui/styled"

export { HoverCard, HoverCardTrigger } from "@ui-sdk/react/hover-card"

export function HoverCardContent({
  className,
  ...props
}: Styled<typeof HoverCardContentPrimitive>) {
  return (
    <HoverCardContentPrimitive
      className={cn(
        "z-50 flex w-80 origin-(--transform-origin) flex-col gap-2 rounded-lg bg-popover p-3 text-sm font-normal text-popover-foreground shadow-md ring-1 ring-foreground/10 popup-motion",
        className,
      )}
      {...props}
    />
  )
}
