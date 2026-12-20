import { ResumableDestination } from "@glass/contracts"
import { Effect, Schema, Semaphore } from "effect"
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity"
import { toast } from "@/components/ui/toast"
import { Backend, backendRuntime, backendRuntimeOf } from "./backend"
import { problemOf, problemText } from "./problems"

export const loadedPlacesAtom = backendRuntime
  .atom(
    Backend.use((backend) => backend.GetSavedPlaces()).pipe(
      Effect.map((places) => places.map(({ destination }) => destination)),
    ),
  )
  .pipe(Atom.keepAlive)

type Area = ResumableDestination["area"]

export const savedIn = <InArea extends Area>(
  destinations: ReadonlyArray<ResumableDestination>,
  area: InArea,
) =>
  destinations.find(
    (destination): destination is Extract<ResumableDestination, { area: InArea }> =>
      destination.area === area,
  )

const currentDestinationsAtom = Atom.make<ReadonlyArray<ResumableDestination>>([]).pipe(
  Atom.keepAlive,
)

const saveLockAtom = Atom.make(() => Semaphore.makeUnsafe(1)).pipe(Atom.keepAlive)

const sameDestination = Schema.toEquivalence(ResumableDestination)

const currentIn = (registry: AtomRegistry.AtomRegistry, area: Area) =>
  savedIn(registry.get(currentDestinationsAtom), area)

export const savedDestinationsAtom = Atom.make((get) => {
  const current = get(currentDestinationsAtom)
  const loaded = get(loadedPlacesAtom)

  if (current.length > 0 && !AsyncResult.isSuccess(loaded)) return AsyncResult.success(current)

  return AsyncResult.map(loaded, (destinations) => [
    ...current,
    ...destinations.filter(({ area }) => current.every((latest) => latest.area !== area)),
  ])
})

const placeSaveDelayMs = 400

const pendingSaves = new WeakMap<AtomRegistry.AtomRegistry, ReturnType<typeof setTimeout>>()

const savePlace = (registry: AtomRegistry.AtomRegistry, destination: ResumableDestination) =>
  void backendRuntimeOf(registry).runPromiseExit(
    registry.get(saveLockAtom).withPermit(
      Effect.gen(function* () {
        if (currentIn(registry, destination.area) !== destination) return

        yield* Backend.use((backend) => backend.SavePlace({ destination }))
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            if (currentIn(registry, destination.area) !== destination) return

            toast({
              type: "error",
              title: "Couldn't save your place",
              description: problemText(problemOf(cause)),
              action: {
                label: "Retry",
                onAction: () => retrySave(registry, destination.area),
              },
            })
          }),
        ),
      ),
    ),
  )

function retrySave(registry: AtomRegistry.AtomRegistry, area: Area): void {
  const destination = currentIn(registry, area)

  if (destination !== undefined) savePlace(registry, destination)
}

const saveReviews = (registry: AtomRegistry.AtomRegistry) => {
  const destination = currentIn(registry, "reviews")

  if (destination !== undefined) savePlace(registry, destination)
}

const scheduleReviewsSave = (registry: AtomRegistry.AtomRegistry) => {
  const existing = pendingSaves.get(registry)

  if (existing !== undefined) clearTimeout(existing)

  pendingSaves.set(
    registry,
    setTimeout(() => {
      pendingSaves.delete(registry)
      saveReviews(registry)
    }, placeSaveDelayMs),
  )
}

export const flushPlaces = (registry: AtomRegistry.AtomRegistry) => {
  const scheduled = pendingSaves.get(registry)

  if (scheduled === undefined) return

  clearTimeout(scheduled)
  pendingSaves.delete(registry)
  saveReviews(registry)
}

export const rememberPlace = (
  registry: AtomRegistry.AtomRegistry,
  destination: ResumableDestination,
) => {
  const current = registry.get(currentDestinationsAtom)
  const latest = current.find(({ area }) => area === destination.area)

  if (latest !== undefined && sameDestination(latest, destination)) return

  registry.set(currentDestinationsAtom, [
    destination,
    ...current.filter(({ area }) => area !== destination.area),
  ])

  if (destination.area === "reviews") scheduleReviewsSave(registry)
  else savePlace(registry, destination)
}
