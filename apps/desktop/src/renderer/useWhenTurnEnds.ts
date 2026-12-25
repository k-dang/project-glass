import { useEffect, useEffectEvent, useRef } from "react"

export function useWhenTurnEnds(lastEnded: string | null, held: boolean, run: () => void) {
  const seen = useRef(lastEnded)
  const onEnded = useEffectEvent(run)

  useEffect(() => {
    if (held || seen.current === lastEnded) return

    seen.current = lastEnded
    onEnded()
  }, [lastEnded, held])
}
