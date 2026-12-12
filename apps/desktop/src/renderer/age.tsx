import { useAtomValue } from "@effect/atom-react"
import { DateTime } from "effect"
import { Atom } from "effect/reactivity"

const minute = 60_000

const minuteClockAtom = Atom.make((get) => {
  const timer = window.setInterval(() => get.setSelf(new Date()), minute)
  get.addFinalizer(() => window.clearInterval(timer))

  return new Date()
})

export const useMinuteClock = () => useAtomValue(minuteClockAtom)

const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" })

export const ago = (date: Date, now: Date) => {
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000)

  if (minutes < 1) return "now"

  if (minutes < 60) return `${minutes}m`

  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`

  if (minutes < 30 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d`

  return dayFormat.format(date)
}

export function Age(props: { at: DateTime.Utc; className: string }) {
  const now = useMinuteClock()

  const at = DateTime.toDateUtc(props.at)

  return (
    <time dateTime={at.toISOString()} className={props.className}>
      {ago(at, now)}
    </time>
  )
}
