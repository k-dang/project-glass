// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react"
import { AtomRegistry } from "effect/reactivity"
import type { PropsWithChildren } from "react"
import type { Appearance } from "@glass/contracts"
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { savedAppearance, useAppearance } from "./theme"

let registry = AtomRegistry.make()

const wrapper = ({ children }: PropsWithChildren) => (
  <RegistryContext.Provider value={registry}>{children}</RegistryContext.Provider>
)

const stubViewTransitions = () => {
  const updates: Array<Promise<void>> = []

  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: ({ update }: { update: () => Promise<void> }) => {
      updates.push(update())

      return {
        ready: Promise.reject(
          new DOMException("Transition was skipped: the window is hidden", "InvalidStateError"),
        ),
      }
    },
  })

  return updates
}

afterEach(() => {
  cleanup()
  registry.dispose()
  registry = AtomRegistry.make()
  localStorage.clear()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.textFont
  delete document.documentElement.dataset.codeFont
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, "startViewTransition")
})

it("keeps native appearance and mounted consumers aligned with the saved appearance", () => {
  const nativeAppearances: Array<Appearance> = []
  vi.stubGlobal("glass", {
    setAppearance: async (appearance: Appearance) => {
      nativeAppearances.push(appearance)

      return "light"
    },
  })
  void stubViewTransitions()

  const settings = renderHook(useAppearance, { wrapper })
  const observer = renderHook(useAppearance, { wrapper })

  act(() => settings.result.current.setTheme("charcoal"))

  expect(observer.result.current.theme).toBe("charcoal")
  expect(document.documentElement.dataset.theme).toBe("charcoal")
  expect(savedAppearance()).toEqual({
    theme: "charcoal",
    colorScheme: "system",
    textFont: "geist",
    codeFont: "system",
  })

  act(() => settings.result.current.setColorScheme("dark"))

  expect(observer.result.current).toMatchObject({
    theme: "charcoal",
    colorScheme: "dark",
  })

  act(() => settings.result.current.setTextFont("inter"))
  act(() => settings.result.current.setCodeFont("jetbrains-mono"))

  expect(observer.result.current).toMatchObject({ textFont: "inter", codeFont: "jetbrains-mono" })
  expect(document.documentElement.dataset).toMatchObject({
    textFont: "inter",
    codeFont: "jetbrains-mono",
  })

  settings.unmount()
  const reopened = renderHook(useAppearance, { wrapper })
  expect(reopened.result.current).toMatchObject({
    theme: "charcoal",
    colorScheme: "dark",
    textFont: "inter",
    codeFont: "jetbrains-mono",
  })
  expect(nativeAppearances).toEqual([
    { theme: "charcoal", colorScheme: "system", textFont: "geist", codeFont: "system" },
    { theme: "charcoal", colorScheme: "dark", textFont: "geist", codeFont: "system" },
    { theme: "charcoal", colorScheme: "dark", textFont: "inter", codeFont: "system" },
    { theme: "charcoal", colorScheme: "dark", textFont: "inter", codeFont: "jetbrains-mono" },
  ])
})

it("uses the default appearance when nothing valid is saved", () => {
  const defaults = { theme: "glass", colorScheme: "system", textFont: "geist", codeFont: "system" }

  expect(savedAppearance()).toEqual(defaults)
  localStorage.setItem("glass.theme", "catppuccin-mocha")
  localStorage.setItem("glass.colorScheme", "sepia")
  localStorage.setItem("glass.textFont", "papyrus")
  localStorage.setItem("glass.codeFont", "papyrus")
  expect(savedAppearance()).toEqual(defaults)
})
