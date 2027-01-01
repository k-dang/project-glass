import type { ComponentProps, KeyboardEvent } from "react"
import { cn } from "cn"
import { Textarea } from "@/components/ui/textarea"

export const submitWithEnter = (event: KeyboardEvent<HTMLElement>) => {
  if (event.nativeEvent.isComposing || event.key !== "Enter" || event.shiftKey) return

  event.preventDefault()
  event.currentTarget
    .closest("form")
    ?.querySelector<HTMLButtonElement>('button[type="submit"]')
    ?.click()
}

export function AnswerField({
  className,
  ...props
}: Omit<ComponentProps<typeof Textarea>, "onKeyDown">) {
  return (
    <Textarea
      className={cn("max-h-40 min-h-8 min-w-0 resize-none py-1.25", className)}
      onKeyDown={submitWithEnter}
      {...props}
    />
  )
}
