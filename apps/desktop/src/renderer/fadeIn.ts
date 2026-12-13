let easing: string | undefined

export const easeOut = () =>
  (easing ??= getComputedStyle(document.documentElement).getPropertyValue("--ease-out"))

export const fadeIn = (element: HTMLElement, from: Keyframe, duration: number) => {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches

  return element.animate([still ? { opacity: 0 } : { opacity: 0, ...from }, {}], {
    duration,
    easing: easeOut(),
  })
}
