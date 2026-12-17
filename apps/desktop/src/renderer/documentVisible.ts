import { Atom } from "effect/reactivity"

const visible = () => document.visibilityState === "visible"

export const documentVisibleAtom = Atom.make((get) => {
  const changed = () => get.setSelf(visible())

  document.addEventListener("visibilitychange", changed)
  get.addFinalizer(() => document.removeEventListener("visibilitychange", changed))

  return visible()
})
