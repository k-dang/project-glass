import { Switch as SwitchPrimitive, SwitchThumb } from "@ui-sdk/react/switch"
import { cn } from "cn"
import type { Styled } from "@/components/ui/styled"

function Switch({ className, onKeyDown, ...props }: Styled<typeof SwitchPrimitive>) {
  return (
    <SwitchPrimitive
      onKeyDown={(event) => {
        onKeyDown?.(event)

        if (event.defaultPrevented || event.key !== "Enter") return
        event.preventDefault()
        event.currentTarget.click()
      }}
      className={cn(
        "peer relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-input px-0.5 transition-[background-color] duration-150 ease-out outline-none after:absolute after:-inset-x-2 after:-inset-y-1 focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:bg-primary data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SwitchThumb className="pointer-events-none block size-4 rounded-full bg-white shadow-xs transition-[translate,background-color] duration-150 ease-out data-checked:translate-x-4 data-checked:bg-primary-foreground motion-reduce:transition-[background-color]" />
    </SwitchPrimitive>
  )
}

export { Switch }
