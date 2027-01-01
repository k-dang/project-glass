import { Atom } from "effect/reactivity"

export const localStorageBooleanAtom = (key: string, initial = false) =>
  Atom.writable(
    () => (localStorage.getItem(key) ?? String(initial)) === "true",
    (ctx, value: boolean) => {
      localStorage.setItem(key, String(value))
      ctx.setSelf(value)
    },
  ).pipe(Atom.keepAlive)
