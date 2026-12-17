import { useCallback, useState } from "react"

export function useWhenVisible() {
  const [visible, setVisible] = useState(globalThis.IntersectionObserver === undefined)

  const setElement = useCallback(
    (element: HTMLElement | null) => {
      if (element === null || visible || globalThis.IntersectionObserver === undefined) {
        return undefined
      }

      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true)
      })

      observer.observe(element)

      return () => observer.disconnect()
    },
    [visible],
  )

  return { setElement, visible }
}
