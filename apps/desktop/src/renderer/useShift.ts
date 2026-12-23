import { type RefObject, useLayoutEffect, useRef } from "react"
import { easeOut } from "./fadeIn"
import type { ThreadsListFolds } from "./threadsArea"

const MAX_ROWS_IN_OR_OUT = 40

const offsetOf = (element: HTMLElement) => {
  const translate = getComputedStyle(element).translate

  return translate === "none" ? 0 : Number.parseFloat(translate.split(" ")[1] ?? "0")
}

const measure = (root: HTMLElement, items: ReadonlyArray<{ item: HTMLElement; key: string }>) => {
  const origin = root.getBoundingClientRect().top

  return items.map(({ item, key }) => {
    const rect = item.getBoundingClientRect()
    const offset = offsetOf(item)

    return { item, key, rect, offset, top: rect.top - origin - offset }
  })
}

const topsOf = (measured: ReadonlyArray<{ key: string; top: number }>) =>
  new Map(measured.map(({ key, top }) => [key, top]))

const itemsIn = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("[data-shift-key]")].map((item) => ({
    item,
    key: item.dataset.shiftKey ?? "",
  }))

const afterPaint = (run: () => void) => {
  let timeout: number | undefined

  const frame = requestAnimationFrame(() => {
    timeout = window.setTimeout(run)
  })

  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(timeout)
  }
}

export function useShift(container: RefObject<HTMLElement | null>, folds: ThreadsListFolds) {
  const last = useRef<{
    order: string
    folds: ThreadsListFolds
    tops: ReadonlyMap<string, number> | null
  }>({ order: "", folds, tops: null })

  const shifts = useRef(new WeakMap<HTMLElement, Animation>())
  const cancelMeasure = useRef(() => {})

  useLayoutEffect(
    () => () => {
      cancelMeasure.current()
      last.current = { ...last.current, order: "", tops: null }
    },
    [],
  )

  useLayoutEffect(() => {
    const root = container.current

    if (root === null) return

    const items = itemsIn(root)
    const order = items.map(({ key }) => key).join("\n")

    const refolded = folds !== last.current.folds

    if (order === last.current.order && !refolded) return

    cancelMeasure.current()

    const before = last.current.tops
    const shown = new Set(items.map(({ key }) => key))

    const still =
      refolded ||
      before === null ||
      items.filter(({ key }) => !before.has(key)).length +
        [...before.keys()].filter((key) => !shown.has(key)).length >
        MAX_ROWS_IN_OR_OUT ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches

    if (still) {
      last.current = { order, folds, tops: null }
      cancelMeasure.current = afterPaint(() => {
        last.current = { order, folds, tops: topsOf(measure(root, itemsIn(root))) }
      })

      return
    }

    const measured = measure(root, items)

    for (const { item, key, rect, offset, top } of measured) {
      const was = before.get(key)

      if (was === undefined) continue

      const from = was + offset - top
      const place = rect.top - offset

      const seen =
        Math.min(place, place + from) < window.innerHeight &&
        Math.max(place, place + from) + rect.height > 0

      if (Math.abs(from) < 1 || !seen) continue

      shifts.current.get(item)?.cancel()
      shifts.current.set(
        item,
        item.animate([{ translate: `0 ${from}px` }, { translate: "0 0" }], {
          duration: 200,
          easing: easeOut(),
        }),
      )
    }

    last.current = { order, folds, tops: topsOf(measured) }
  })
}
