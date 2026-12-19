import { InputPending } from "@glass/contracts"
import {
  Context,
  Deferred,
  type Duration,
  Effect,
  Option,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect"

export const InputRevoked = Context.Reference<Effect.Effect<void>>("@glass/server/InputRevoked", {
  defaultValue: () => Effect.never,
})

export class AlreadyWaiting extends Schema.TaggedError<AlreadyWaiting>()("AlreadyWaiting", {
  on: Schema.Literals(["session", "subject"]),
}) {}

interface Waiting<Item, Result> {
  readonly item: Item
  readonly session: string
  readonly slot: Deferred.Deferred<Result>
  readonly settled: Deferred.Deferred<void>
}

export const inboxWaitsOf = <Item, Result>(options: {
  readonly idOf: (item: Item) => string
  readonly subjectOf?: (item: Item) => string
  readonly timedOut: Result
  readonly cancelled: Result
}) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    const receipts = new Map<string, { owner: string; slot: Deferred.Deferred<Result> }>()

    const readResult = Effect.fnUntraced(function* (id: string, owner: string) {
      const receipt = receipts.get(id)

      if (!receipt || receipt.owner !== owner) return Option.none<Result | InputPending>()

      if (!(yield* Deferred.isDone(receipt.slot)))
        return Option.some(InputPending.make({ requestId: id }))

      return Option.some(yield* Deferred.await(receipt.slot))
    })

    const pending = yield* SubscriptionRef.make<ReadonlyArray<Waiting<Item, Result>> | null>([])

    const publish = (slot: Deferred.Deferred<Result>, result: Result) =>
      Deferred.succeed(slot, result).pipe(Effect.ignore)

    const resolve = (id: string, result: Result) =>
      SubscriptionRef.modify(pending, (items) => {
        const found = items?.find(({ item }) => options.idOf(item) === id)

        return found === undefined || items === null
          ? ([undefined, items] as const)
          : ([found.slot, items.filter((item) => item !== found)] as const)
      }).pipe(
        Effect.flatMap((slot) =>
          slot === undefined ? Effect.succeed(false) : publish(slot, result).pipe(Effect.as(true)),
        ),
        Effect.uninterruptible,
      )

    const sameSubject = (a: Item, b: Item) =>
      options.subjectOf !== undefined && options.subjectOf(a) === options.subjectOf(b)

    const wait = (
      item: Item,
      session: string,
      timeout: Duration.Duration,
      asyncOwner: string | null,
    ) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const slot = yield* Deferred.make<Result>()
          const settled = yield* Deferred.make<void>()
          const id = options.idOf(item)

          const refused = yield* SubscriptionRef.modify(pending, (items) => {
            if (items === null) return ["closed" as const, null] as const

            if (items.some((waiting) => waiting.session === session))
              return ["session" as const, items] as const

            if (items.some((waiting) => sameSubject(waiting.item, item)))
              return ["subject" as const, items] as const

            return [null, [...items, { item, session, slot, settled }]] as const
          })

          if (refused === "closed") return options.cancelled

          if (refused !== null) return yield* new AlreadyWaiting({ on: refused })

          const awaitAnswer = restore(
            Effect.scoped(
              Effect.gen(function* () {
                yield* Effect.sleep(timeout).pipe(
                  Effect.andThen(resolve(id, options.timedOut)),
                  Effect.forkScoped,
                )

                const revoked = yield* InputRevoked
                yield* revoked.pipe(
                  Effect.andThen(resolve(id, options.cancelled)),
                  Effect.forkScoped,
                )

                return yield* Deferred.await(slot)
              }),
            ),
          ).pipe(
            Effect.onInterrupt(() => resolve(id, options.cancelled)),
            Effect.ensuring(Deferred.succeed(settled, undefined)),
          )

          if (asyncOwner === null) return yield* awaitAnswer

          receipts.set(id, { owner: asyncOwner, slot })
          yield* awaitAnswer.pipe(
            Effect.andThen(Effect.sleep("1 hour")),
            Effect.ensuring(Effect.sync(() => receipts.delete(id))),
            Effect.forkIn(scope, { uninterruptible: false }),
          )

          return InputPending.make({ requestId: id })
        }),
      )

    const find = (id: string) =>
      SubscriptionRef.get(pending).pipe(
        Effect.map((items) =>
          Option.fromNullishOr(items?.find(({ item }) => options.idOf(item) === id)?.item),
        ),
      )

    const close = Effect.gen(function* () {
      const items = yield* SubscriptionRef.modify(
        pending,
        (current) => [current ?? [], null] as const,
      )

      yield* Effect.forEach(items, ({ slot }) => publish(slot, options.cancelled), {
        discard: true,
        concurrency: "unbounded",
      })
      yield* Effect.forEach(items, ({ settled }) => Deferred.await(settled), {
        discard: true,
        concurrency: "unbounded",
      })
    })

    return {
      wait,
      result: readResult,
      resolve,
      find,
      watch: () =>
        SubscriptionRef.changes(pending).pipe(
          Stream.map((items) => items?.map(({ item }) => item) ?? []),
        ),
      close,
    }
  })
