import { createContext, type RefObject, use, useLayoutEffect, useRef } from "react"
import { fadeIn } from "./fadeIn"

export const threadLink =
  "flex flex-col gap-0.5 rounded-lg px-2 py-2 outline-none group-hover/row:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:focus-visible:ring-0"

export const PreviousThreads = createContext<RefObject<ReadonlySet<string> | null>>({
  current: null,
})

export function useArrival<E extends HTMLElement>(animates: boolean, id?: string) {
  const previous = use(PreviousThreads)
  const ref = useRef<E>(null)

  useLayoutEffect(() => {
    if (animates && previous.current && (!id || !previous.current.has(id)) && ref.current !== null)
      fadeIn(ref.current, { translate: "0 -0.375rem" }, 200)
  }, [animates, previous, id])

  return ref
}

export function GroupHeading(props: { name: string }) {
  const ref = useArrival<HTMLHeadingElement>(true)

  return (
    <h2
      ref={ref}
      data-shift-key={`group:${props.name}`}
      className="px-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"
    >
      {props.name}
    </h2>
  )
}
