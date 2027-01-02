import { ArrowUp } from "lucide-react"
import { type PointerEvent, useRef } from "react"
import { Button } from "@/components/ui/button"

export function SendButton(props: { disabled: boolean }) {
  const light = useRef<HTMLSpanElement>(null)
  const bounds = useRef<DOMRect>(null)

  const measure = (event: PointerEvent<HTMLElement>) => {
    bounds.current = event.currentTarget.getBoundingClientRect()
  }

  const followPointer = (event: PointerEvent<HTMLElement>) => {
    if (bounds.current === null || light.current === null) return

    const { left, top, width, height } = bounds.current
    const x = ((event.clientX - left) / width - 0.5) * 14
    const y = ((event.clientY - top) / height - 0.5) * 9 - 2
    light.current.style.transform = `translate(${x}px, ${y}px)`
  }

  const settle = () => {
    bounds.current = null
    light.current?.style.removeProperty("transform")
  }

  return (
    <Button
      type="submit"
      variant="bare"
      className="glass-bead"
      disabled={props.disabled}
      aria-label="Send"
      onPointerEnter={measure}
      onPointerMove={followPointer}
      onPointerLeave={settle}
    >
      <span ref={light} data-bead="light" />
      <span data-bead="rim" />
      <span data-bead="gloss" />
      <ArrowUp />
    </Button>
  )
}
