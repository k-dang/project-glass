import { Radio, RadioGroup as RadioGroupPrimitive, RadioIndicator } from "@ui-sdk/react/radio"
import { cn } from "cn"
import { ignoreEnter, skipNull } from "./primitive"
import type { Styled } from "@/components/ui/styled"

function RadioGroup<T extends string>({
  className,
  onValueChange,
  ...props
}: Styled<typeof RadioGroupPrimitive<T>, "onValueChange"> & {
  onValueChange?: (value: T) => void
}) {
  return (
    <RadioGroupPrimitive<T>
      className={cn("grid w-full gap-2", className)}
      onValueChange={skipNull(onValueChange)}
      {...props}
    />
  )
}

function RadioGroupItem({ className, onKeyDown, ...props }: Styled<typeof Radio, "children">) {
  return (
    <Radio
      onKeyDown={ignoreEnter(onKeyDown)}
      className={cn(
        "relative flex aspect-square size-4 shrink-0 items-center justify-center rounded-full border border-input outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-disabled:cursor-not-allowed data-disabled:opacity-50 dark:bg-input/30 data-checked:border-primary data-checked:bg-primary dark:data-checked:bg-primary",
        className,
      )}
      {...props}
    >
      <RadioIndicator className="size-1.5 rounded-full bg-primary-foreground" />
    </Radio>
  )
}

export { RadioGroup, RadioGroupItem }
