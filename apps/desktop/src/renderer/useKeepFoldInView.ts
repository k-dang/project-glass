import { useEffect, useRef } from "react"

const MARGIN = 12

export function useKeepFoldInView() {
  const following = useRef<{ observer: ResizeObserver; keepInView: () => void }>(undefined)

  const stop = () => {
    following.current?.observer.disconnect()
    following.current = undefined
  }

  useEffect(() => () => following.current?.observer.disconnect(), [])

  const follow = (element: HTMLElement, foldedHeight: number) => {
    stop()
    const viewport = element.closest("[data-slot=message-scroller-viewport]")

    if (!viewport) return

    const keepInView = () => {
      const top = viewport.getBoundingClientRect().top + MARGIN
      const hidden = top + foldedHeight - element.getBoundingClientRect().bottom

      if (hidden > 0) viewport.scrollTop -= hidden
    }

    const observer = new ResizeObserver(keepInView)
    observer.observe(element)
    following.current = { observer, keepInView }
  }

  const settle = () => {
    following.current?.keepInView()
    stop()
  }

  return { follow, settle, stop }
}
