import type * as React from "react"
import {
  Select as SelectPrimitive,
  SelectContent as SelectContentPrimitive,
  SelectItem as SelectItemPrimitive,
  SelectItemIndicator,
  SelectSeparator as SelectSeparatorPrimitive,
  SelectTrigger as SelectTriggerPrimitive,
  SelectValue as SelectValuePrimitive,
  type ListItem,
  type SelectValueChangeReason,
} from "@ui-sdk/react/select"
import { cn } from "cn"
import { CheckIcon, ChevronDownIcon } from "lucide-react"

type Styled<C extends React.ElementType, Also extends string = never> = Omit<
  React.ComponentProps<C>,
  "className" | Also
> & { className?: string }

interface ValueChange {
  reason: SelectValueChangeReason
}

interface SelectRootProps<T> {
  items?: ReadonlyArray<ListItem<T>> | undefined
  disabled?: boolean | undefined
  onOpenChange?: ((open: boolean) => void) | undefined
  children?: React.ReactNode
}

function Select<T extends string>(
  props: SelectRootProps<T> & {
    multiple?: false
    value: T | null
    onValueChange: (value: T | null, change: ValueChange) => void
  },
): React.JSX.Element
function Select<T extends string>(
  props: SelectRootProps<T> & {
    multiple: true
    value: Array<T>
    onValueChange: (value: Array<T>, change: ValueChange) => void
  },
): React.JSX.Element
function Select({
  items,
  disabled,
  onOpenChange,
  ...rest
}: SelectRootProps<string> &
  (
    | {
        multiple?: false
        value: string | null
        onValueChange: (value: string | null, change: ValueChange) => void
      }
    | {
        multiple: true
        value: Array<string>
        onValueChange: (value: Array<string>, change: ValueChange) => void
      }
  )) {
  const options = {
    ...(items !== undefined && { items: [...items] }),
    ...(disabled !== undefined && { disabled }),
    ...(onOpenChange !== undefined && { onOpenChange }),
  }

  return rest.multiple === true ? (
    <SelectPrimitive {...options} {...rest} />
  ) : (
    <SelectPrimitive {...options} {...rest} />
  )
}

function SelectValue({ className, ...props }: Styled<typeof SelectValuePrimitive>) {
  return <SelectValuePrimitive className={cn("flex flex-1 text-left", className)} {...props} />
}

function SelectTrigger({
  className,
  size = "default",
  indicator = true,
  children,
  ...props
}: Styled<typeof SelectTriggerPrimitive, "children"> & {
  children?: React.ReactNode
  size?: "sm" | "default"
  indicator?: boolean | undefined
}) {
  return (
    <SelectTriggerPrimitive
      data-size={size}
      className={cn(
        "flex w-fit cursor-pointer items-center justify-between gap-1.5 rounded-lg border border-input bg-transparent py-2 pr-2 pl-2.5 text-sm whitespace-nowrap transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-placeholder:text-muted-foreground data-[size=default]:h-8 data-[size=sm]:h-7 data-[size=sm]:rounded-[min(var(--radius-md),10px)] *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 dark:bg-input/30 dark:hover:bg-input/50 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      {children}
      {indicator && (
        <ChevronDownIcon className="pointer-events-none size-4 text-muted-foreground" />
      )}
    </SelectTriggerPrimitive>
  )
}

function SelectContent({
  className,
  sideOffset = 4,
  ...props
}: Styled<typeof SelectContentPrimitive>) {
  return (
    <SelectContentPrimitive
      sideOffset={sideOffset}
      className={cn(
        "relative isolate z-50 max-h-(--available-height) w-(--anchor-width) min-w-36 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 popup-motion",
        className,
      )}
      {...props}
    />
  )
}

function SelectItem({
  className,
  children,
  ...props
}: Styled<typeof SelectItemPrimitive, "children"> & {
  children?: React.ReactNode
}) {
  return (
    <SelectItemPrimitive
      className={cn(
        "relative flex w-full cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
        className,
      )}
      {...props}
    >
      <span className="flex flex-1 shrink-0 gap-2 whitespace-nowrap">{children}</span>
      <SelectItemIndicator className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
        <CheckIcon className="pointer-events-none" />
      </SelectItemIndicator>
    </SelectItemPrimitive>
  )
}

function SelectSeparator({ className, ...props }: Styled<typeof SelectSeparatorPrimitive>) {
  return (
    <SelectSeparatorPrimitive
      className={cn("pointer-events-none -mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

export { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue }
