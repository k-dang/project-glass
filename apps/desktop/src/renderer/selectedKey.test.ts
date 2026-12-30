import { Atom } from "effect/reactivity"
import { expect, it } from "vite-plus/test"
import { eventually } from "../../test/eventually"
import { renderedRegistry } from "../../test/registry"
import { selectedKeyAtom } from "./selectedKey"

it("follows the selected key as keys come and go", async () => {
  const keysAtom = Atom.make<ReadonlyArray<string>>(["b", "c", "d"]).pipe(Atom.keepAlive)
  const selectedAtom = selectedKeyAtom(keysAtom)
  const registry = renderedRegistry()

  const selectedAfter = (...keys: ReadonlyArray<string>) => {
    registry.set(keysAtom, keys)

    return registry.get(selectedAtom)
  }

  const unmount = registry.mount(selectedAtom)
  expect(registry.get(selectedAtom)).toBe("b")
  expect(selectedAfter("a", "b", "c", "d")).toBe("b")
  expect(selectedAfter("a", "c", "d")).toBe("c")

  registry.set(selectedAtom, "d")
  expect(registry.get(selectedAtom)).toBe("d")
  expect(selectedAfter()).toBeNull()
  expect(selectedAfter("a", "c", "d")).toBe("d")
  expect(selectedAfter("a", "c")).toBe("c")

  selectedAfter("a", "c", "d")
  unmount()

  const unused = Atom.make(null)
  registry.get(unused)
  await eventually(() => expect(registry.getNodes().has(unused)).toBe(false))

  expect(registry.getNodes().has(selectedAtom)).toBe(true)
  expect(selectedAfter("a", "d")).toBe("d")
})
