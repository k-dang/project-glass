import { use, useEffect, useState } from "react"
import { Hidden } from "./hidden"

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`

export function Elapsed(props: { startedAt: number }) {
  const [now, setNow] = useState(Date.now)
  const hidden = use(Hidden)

  useEffect(() => {
    if (hidden) return undefined

    const tick = () => setNow(Date.now())
    const timer = window.setInterval(tick, 1000)
    tick()

    return () => window.clearInterval(timer)
  }, [hidden])

  return (
    <span
      aria-label="Time elapsed"
      className="font-mono text-xs text-muted-foreground tabular-nums"
    >
      {clock(Math.max(0, Math.floor((now - props.startedAt) / 1000)))}
    </span>
  )
}
