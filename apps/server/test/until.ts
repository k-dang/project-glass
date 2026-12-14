import { Effect, Formatter, Option, Stream } from "effect"

export const waitLimit = 20_000

const lastSeen = <A>(last: Option.Option<A>) => {
  if (Option.isNone(last)) return "nothing arrived"
  const shown = Formatter.format(last.value)

  return `last saw ${shown.length > 4_000 ? `${shown.slice(0, 1_000)} ... ${shown.slice(-3_000)}` : shown}`
}

const afterLimit = (failure: () => string) =>
  Effect.callback<never>((resume) => {
    // WARNING: a real deadline, so it fires under TestClock too.
    const timer = setTimeout(() => resume(Effect.die(new Error(failure()))), waitLimit)

    return Effect.sync(() => clearTimeout(timer))
  })

const always = () => true

export function until<A, B extends A, E, R>(
  stream: Stream.Stream<A, E, R>,
  arrived: (value: A) => value is B,
  waitingFor?: string,
): Effect.Effect<B, E, R>
export function until<A, E, R>(
  stream: Stream.Stream<A, E, R>,
  arrived?: (value: A) => boolean,
  waitingFor?: string,
): Effect.Effect<A, E, R>
export function until<A, E, R>(
  stream: Stream.Stream<A, E, R>,
  arrived: (value: A) => boolean = always,
  waitingFor = arrived === always ? "a first value" : arrived.toString(),
): Effect.Effect<A, E, R> {
  return Effect.suspend(() => {
    let last = Option.none<A>()

    return stream.pipe(
      Stream.tap((value) => Effect.sync(() => (last = Option.some(value)))),
      Stream.filter(arrived),
      Stream.runHead,
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.die(new Error(`The stream ended before ${waitingFor}; ${lastSeen(last)}`)),
          onSome: Effect.succeed,
        }),
      ),
      Effect.raceFirst(
        afterLimit(() => `Waited ${waitLimit / 1000}s for ${waitingFor}; ${lastSeen(last)}`),
      ),
    )
  })
}
