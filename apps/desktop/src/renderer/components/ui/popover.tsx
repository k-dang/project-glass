import type * as React from "react"
import {
  Popover,
  PopoverClose,
  PopoverContent as PopoverContentPrimitive,
  PopoverDescription as PopoverDescriptionPrimitive,
  PopoverTitle as PopoverTitlePrimitive,
  PopoverTrigger,
} from "@ui-sdk/react/popover"
import { cn } from "cn"

type Styled<C extends React.ElementType> = Omit<React.ComponentProps<C>, "className"> & {
  className?: string
}

function PopoverContent({
  className,
  align = "center",
  side = "bottom",
  sideOffset = 4,
  ...props
}: Styled<typeof PopoverContentPrimitive>) {
  return (
    <PopoverContentPrimitive
      align={align}
      side={side}
      sideOffset={sideOffset}
      className={cn(
        "z-50 flex w-72 origin-(--transform-origin) flex-col gap-2.5 rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden popup-motion",
        className,
      )}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: Styled<typeof PopoverTitlePrimitive>) {
  return <PopoverTitlePrimitive className={cn("font-medium", className)} {...props} />
}

function PopoverDescription({ className, ...props }: Styled<typeof PopoverDescriptionPrimitive>) {
  return (
    <PopoverDescriptionPrimitive className={cn("text-muted-foreground", className)} {...props} />
  )
}

export { Popover, PopoverClose, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger }
