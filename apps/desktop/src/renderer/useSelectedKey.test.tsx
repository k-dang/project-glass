// @vitest-environment happy-dom
import { RegistryContext, useAtomValue } from "@effect/atom-react"
import { act, render, screen } from "@testing-library/react"
import { Atom } from "effect/reactivity"
import { expect, it, vi } from "vite-plus/test"
import { renderedRegistry } from "../../test/registry"
import { useSelectedKey } from "./useSelectedKey"

const shown = () => ["card", "list"].map((name) => screen.getByRole("status", { name }).textContent)

it("follows the shown key as keys come and go, without writing the shared pick while rendering", ({
  onTestFinished,
}) => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  onTestFinished(() => errors.mockRestore())

  const pickedAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive)
  const keysAtom = Atom.make<ReadonlyArray<string>>(["b", "c", "d"]).pipe(Atom.keepAlive)
  const registry = renderedRegistry()

  function Card() {
    const [selected] = useSelectedKey(pickedAtom, useAtomValue(keysAtom))

    return <output aria-label="card">{selected}</output>
  }

  function List() {
    return <output aria-label="list">{useAtomValue(pickedAtom)}</output>
  }

  const area = () =>
    render(
      <RegistryContext value={registry}>
        <Card />
        <List />
      </RegistryContext>,
    )

  const keysBecome = (...keys: ReadonlyArray<string>) => act(() => registry.set(keysAtom, keys))

  const { unmount } = area()
  expect(shown()).toEqual(["b", "b"])

  keysBecome("a", "b", "c", "d")
  expect(shown()).toEqual(["b", "b"])

  keysBecome("a", "c", "d")
  expect(shown()).toEqual(["c", "c"])

  act(() => registry.set(pickedAtom, "d"))
  expect(shown()).toEqual(["d", "d"])

  keysBecome("a", "c")
  expect(shown()).toEqual(["c", "c"])

  unmount()
  area()
  expect(shown()).toEqual(["c", "c"])

  expect(errors.mock.calls).toEqual([])
})
