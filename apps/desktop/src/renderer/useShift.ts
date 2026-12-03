import { type RefObject, useLayoutEffect, useRef } from "react"

const offsetOf = (element: HTMLElement) => {
  const translate = getComputedStyle(element).translate

  return translate === "none" ? 0 : Number.parseFloat(translate.split(" ")[1] ?? "0")
}

const MAX_ROWS_IN_OR_OUT = 40

export function useShift(container: RefObject<HTMLElement | null>) {
  const last = useRef({ order: "", tops: new Map<string, number>() })

  useLayoutEffect(() => {
    const root = container.current

    if (root === null) return

    const items = [...root.querySelectorAll<HTMLElement>("[data-shift-key]")].map((item) => ({
      item,
      key: item.dataset.shiftKey ?? "",
    }))

    const keys = items.map(({ key }) => key)
    const order = keys.join("\n")

    if (order === last.current.order) return

    const shown = new Set(keys)
    const entering = keys.filter((key) => !last.current.tops.has(key)).length
    const leaving = [...last.current.tops.keys()].filter((key) => !shown.has(key)).length

    const still =
      entering + leaving > MAX_ROWS_IN_OR_OUT ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches

    const easing = getComputedStyle(document.documentElement).getPropertyValue("--ease-out")
    const origin = root.getBoundingClientRect().top
    const tops = new Map<string, number>()
    const moves: Array<{ item: HTMLElement; from: number }> = []

    for (const { item, key } of items) {
      const offset = offsetOf(item)
      const top = item.getBoundingClientRect().top - origin - offset
      tops.set(key, top)

      const before = last.current.tops.get(key)

      if (still || before === undefined) continue

      const from = before + offset - top

      if (Math.abs(from) >= 1) moves.push({ item, from })
    }

    for (const { item, from } of moves) {
      for (const running of item.getAnimations()) if (running.id === "shift") running.cancel()

      const shift = item.animate([{ translate: `0 ${from}px` }, { translate: "0 0" }], {
        duration: 200,
        easing,
      })

      shift.id = "shift"
    }

    last.current = { order, tops }
  })
}
