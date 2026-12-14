import { Effect, Formatter, Option, Stream } from "effect"

export const waitLimit = 20_000

// WARNING: a real timer, so a wait's limit still runs out under TestClock.
export const nativeSleep = (millis: number) =>
  Effect.callback<void>((resume) => {
    const timer = setTimeout(() => resume(Effect.void), millis)

    return Effect.sync(() => clearTimeout(timer))
  })

const lastSeen = <A>(last: Option.Option<A>) => {
  if (Option.isNone(last)) return "nothing arrived"
  const shown = Formatter.format(last.value)

  return `last saw ${shown.length > 4_000 ? `${shown.slice(0, 1_000)} ... ${shown.slice(-3_000)}` : shown}`
}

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
  arrived?: (value: A) => boolean,
  waitingFor?: string,
): Effect.Effect<A, E, R> {
  return Effect.suspend(() => {
    let last = Option.none<A>()

    const failure = (problem: string) =>
      Effect.suspend(() =>
        Effect.die(
          new Error(
            `${problem} ${waitingFor ?? arrived?.toString() ?? "a first value"}; ${lastSeen(last)}`,
          ),
        ),
      )

    return stream.pipe(
      Stream.tap((value) => Effect.sync(() => (last = Option.some(value)))),
      Stream.filter(arrived ?? (() => true)),
      Stream.runHead,
      Effect.flatMap(
        Option.match({
          onNone: () => failure("The stream ended before"),
          onSome: Effect.succeed,
        }),
      ),
      Effect.raceFirst(
        nativeSleep(waitLimit).pipe(Effect.andThen(failure(`Waited ${waitLimit / 1000}s for`))),
      ),
    )
  })
}
