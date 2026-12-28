import { useAtom } from "@effect/atom-react"
import { Atom } from "effect/reactivity"
import { useEffect, useRef } from "react"
import type { SettingId } from "./settingsSections"

export const soughtSettingAtom = Atom.make<SettingId | null>(null)

export function useSoughtSetting<E extends HTMLElement>(setting: SettingId | undefined) {
  const [sought, setSought] = useAtom(soughtSettingAtom)
  const ref = useRef<E>(null)
  const isSought = setting !== undefined && setting === sought

  useEffect(() => {
    if (!isSought) return

    ref.current?.scrollIntoView({ block: "center" })
    ref.current?.focus({ preventScroll: true })
  }, [isSought])

  return {
    ref,
    ...(isSought && {
      tabIndex: -1,
      "data-sought": "",
      onBlur: () => setSought(null),
    }),
  }
}
