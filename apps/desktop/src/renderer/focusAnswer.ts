import type { AtomRegistry } from "effect/reactivity"
import { mountedComposersAtom } from "./composer"
import { answersOf, type Place } from "./attentionQueue"

export const focusAnswer = (within: Element | null | undefined, options?: FocusOptions) =>
  (
    within?.querySelector<HTMLElement>("[data-deny], [role=radio][aria-checked=true]") ??
    within?.querySelector<HTMLElement>("[role=radio], [role=checkbox], textarea")
  )?.focus({ preventScroll: true, ...options })

const isShown = (element: Element) =>
  element.closest("[inert]") === null && element.checkVisibility()

const shownElement = (selector: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(isShown)

const focusIn = (registry: AtomRegistry.AtomRegistry, place: Place) => {
  const answers = answersOf(place)

  if (answers !== null) {
    const within = shownElement(`[data-answers="${answers}"]`)
    focusAnswer(within, { focusVisible: true })

    if (!within?.contains(document.activeElement)) return false

    document.activeElement?.scrollIntoView({ block: "nearest" })

    return true
  }

  const composer =
    place.in === "thread"
      ? registry
          .get(mountedComposersAtom(place.threadId))
          .findLast(({ element }) => isShown(element))
      : undefined

  composer?.focus()

  return composer !== undefined
}

const FIND_MS = 8000

const SETTLE_MS = 350

const isModifier = ({ key }: KeyboardEvent) => ["Control", "Meta", "Shift", "Alt"].includes(key)

export const focusWhenReady = (
  registry: AtomRegistry.AtomRegistry,
  place: Place,
  landing: AbortController,
) => {
  const { signal } = landing
  const started = performance.now()
  let landed: { readonly on: Element | null; readonly at: number } | null = null

  const check = () => {
    if (signal.aborted) return
    const now = performance.now()

    if (landed === null || document.activeElement !== landed.on) {
      if (focusIn(registry, place)) landed = { on: document.activeElement, at: landed?.at ?? now }
    }

    if (now - (landed?.at ?? started) > (landed === null ? FIND_MS : SETTLE_MS)) landing.abort()
    else requestAnimationFrame(check)
  }

  window.addEventListener(
    "keydown",
    (event) => {
      if (!isModifier(event) && landed !== null) landing.abort()
    },
    { capture: true, signal },
  )
  window.addEventListener("pointerdown", () => landing.abort(), { capture: true, signal })
  requestAnimationFrame(check)
}
