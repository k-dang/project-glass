import { RegistryContext, scheduleTask } from "@effect/atom-react"
import { cleanup } from "@testing-library/react"
import { Effect, Layer } from "effect"
import { type Atom, AtomRegistry } from "effect/reactivity"
import { type ReactNode, useState } from "react"

const live = new Set<AtomRegistry.AtomRegistry>()

const closing = new Set<Promise<void>>()

const scheduled = new Map<() => void, () => void>()

const tracked = (task: () => void) => {
  const run = () => {
    scheduled.delete(run)
    task()
  }

  const cancel = scheduleTask(run)

  scheduled.set(run, cancel)

  return () => {
    scheduled.delete(run)
    cancel()
  }
}

export const RegistryProvider = ({
  initialValues,
  children,
}: {
  readonly initialValues?: Iterable<readonly [Atom.Atom<any>, any]>
  readonly children: ReactNode
}) => {
  const [registry] = useState(() => renderedRegistry(initialValues))

  return <RegistryContext.Provider value={registry}>{children}</RegistryContext.Provider>
}

export const renderedRegistry = (initialValues?: Iterable<readonly [Atom.Atom<any>, any]>) =>
  disposedAfterTest(AtomRegistry.make({ initialValues, scheduleTask: tracked }))

export const disposedAfterTest = (registry: AtomRegistry.AtomRegistry) => {
  live.add(registry)

  return registry
}

export const closedAfterTest = <A, E, R>(layer: Layer.Layer<A, E, R>) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const closed = Promise.withResolvers<void>()
      closing.add(closed.promise)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          closing.delete(closed.promise)
          closed.resolve()
        }),
      )

      return yield* Layer.build(layer)
    }),
  )

export const disposeRegistries = async () => {
  cleanup()

  while (scheduled.size > 0)
    for (const [run, cancel] of scheduled) {
      cancel()
      run()
    }

  for (const registry of live) registry.dispose()

  live.clear()

  await Promise.all(closing)
}
