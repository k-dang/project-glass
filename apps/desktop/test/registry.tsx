import { RegistryContext, scheduleTask } from "@effect/atom-react"
import { Effect, Layer } from "effect"
import { type Atom, AtomRegistry } from "effect/reactivity"
import { type ReactNode, useState } from "react"
import { beforeEach } from "vite-plus/test"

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

const MAX_DRAIN_PASSES = 100

const abandonScheduled = () => {
  for (const cancel of scheduled.values()) cancel()
  scheduled.clear()
}

const drainScheduled = () => {
  for (let pass = 0; scheduled.size > 0; pass++) {
    if (pass === MAX_DRAIN_PASSES)
      throw new Error(
        `Atom work was still rescheduling itself after ${MAX_DRAIN_PASSES} passes: something this test started never settles.`,
      )

    for (const [run, cancel] of Array.from(scheduled)) {
      cancel()
      run()
    }
  }
}

const disposeRegistries = async () => {
  const registries = Array.from(live)
  live.clear()

  try {
    try {
      drainScheduled()
    } finally {
      for (const registry of registries) registry.dispose()
    }

    drainScheduled()
  } catch (error) {
    abandonScheduled()
    closing.clear()

    throw error
  }

  const layers = Array.from(closing)
  closing.clear()
  await Promise.all(layers)

  try {
    drainScheduled()
  } catch (error) {
    abandonScheduled()

    throw error
  }

  if (live.size > 0 || closing.size > 0) {
    const late = Array.from(live)
    live.clear()

    for (const registry of late) registry.dispose()
    abandonScheduled()
    closing.clear()

    throw new Error(
      "This test made an atom registry or backend after its registries were disposed: something it started kept running past the test.",
    )
  }
}

beforeEach(() => disposeRegistries)
