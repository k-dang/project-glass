import type { ReactNode } from "react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export const chip =
  "h-7 w-auto max-w-64 gap-1.5 border-none bg-transparent px-2 text-xs text-muted-foreground shadow-none hover:bg-accent hover:text-accent-foreground dark:bg-transparent dark:hover:bg-accent"

export const minorChip = "shrink-[3] @max-lg:shrink-0 @max-lg:[&_[data-slot=select-value]]:hidden"

interface ChipItem<Value extends string> {
  readonly value: Value
  readonly label: string
  readonly title?: string | undefined
}

const ACTION_KEY = "\0action"

export function ChipSelect<Value extends string>(props: {
  label: string
  icon?: ReactNode
  value: Value | null
  items: ReadonlyArray<ChipItem<Value>>
  onValueChange: (value: Value) => void
  onOpenChange?: (open: boolean) => void
  placeholder?: string
  disabled?: boolean
  busy?: boolean
  className?: string
  align?: "start" | "end"
  indicator?: boolean
  action?: { label: string; icon: ReactNode; onSelect: () => void; disabled: boolean } | undefined
}) {
  if (props.items.length === 0 && props.action !== undefined)
    return (
      <Button
        type="button"
        variant="ghost"
        className={cn(
          chip,
          "rounded-md py-2 font-normal hover:text-muted-foreground",
          props.className,
        )}
        disabled={props.disabled || props.action.disabled}
        onClick={props.action.onSelect}
      >
        {props.action.icon}
        {props.action.label}
      </Button>
    )

  const valueLabel =
    props.items.find((item) => item.value === props.value)?.label ?? props.placeholder

  return (
    <Select<Value | typeof ACTION_KEY>
      value={props.value}
      items={
        props.action === undefined
          ? props.items
          : [
              ...props.items,
              { value: ACTION_KEY, label: props.action.label, disabled: props.action.disabled },
            ]
      }
      disabled={props.disabled}
      onOpenChange={props.onOpenChange}
      onValueChange={(chosen, change) => {
        if (chosen === ACTION_KEY) {
          change.cancel()

          if (change.reason !== "list-navigation") props.action?.onSelect()
        } else if (chosen !== null) props.onValueChange(chosen)
      }}
    >
      <SelectTrigger
        aria-label={props.label}
        aria-busy={props.busy}
        title={valueLabel}
        size="sm"
        indicator={props.indicator}
        className={cn(chip, props.className)}
      >
        {props.icon}
        <SelectValue className="min-w-0">
          <span className="truncate">{valueLabel}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        side="top"
        align={props.align ?? "start"}
        alignItemWithTrigger={false}
        className="w-auto max-w-80 min-w-48 p-1"
      >
        {props.items.map((item) => (
          <SelectItem
            key={item.value}
            value={item.value}
            title={item.title}
            className="py-1.5 text-xs"
          >
            {item.label}
          </SelectItem>
        ))}
        {props.action !== undefined && (
          <>
            <SelectSeparator />
            <SelectItem
              value={ACTION_KEY}
              disabled={props.action.disabled}
              className="cursor-pointer py-1.5 text-xs text-muted-foreground"
            >
              {props.action.icon}
              {props.action.label}
            </SelectItem>
          </>
        )}
      </SelectContent>
    </Select>
  )
}
