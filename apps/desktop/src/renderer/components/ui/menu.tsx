import {
  Menu,
  MenuContextTrigger,
  MenuContent as Content,
  MenuItem as Item,
  MenuSeparator as Separator,
  MenuTrigger,
} from "@ui-sdk/react/menu"
import { cn } from "cn"
import type { Styled } from "@/components/ui/styled"

function MenuContent<T>({ className, ...props }: Styled<typeof Content<T>>) {
  return (
    <Content<T>
      className={cn(
        "z-50 w-max origin-(--transform-origin) rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden popup-motion",
        className,
      )}
      {...props}
    />
  )
}

function MenuItem({ className, ...props }: Styled<typeof Item>) {
  return (
    <Item
      className={cn(
        "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none data-destructive:text-destructive data-disabled:opacity-50 data-highlighted:bg-accent data-destructive:data-highlighted:bg-destructive/10",
        className,
      )}
      {...props}
    />
  )
}

function MenuSeparator({ className, ...props }: Styled<typeof Separator>) {
  return (
    <Separator
      className={cn("pointer-events-none -mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

export { Menu, MenuContent, MenuContextTrigger, MenuItem, MenuSeparator, MenuTrigger }
