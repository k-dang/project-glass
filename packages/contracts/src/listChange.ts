import { Array as Arr, Schema, Stream } from "effect"

const Reuse = Schema.Struct({ from: Schema.Int, end: Schema.Int, after: Schema.Int })

export const ListChange = <Row extends Schema.Top>(row: Row) =>
  Schema.Union([
    Schema.Array(row),
    Schema.Struct({ changed: Schema.Array(row), reuse: Schema.Array(Reuse) }),
  ])

type ListChange<A> =
  | ReadonlyArray<A>
  | {
      readonly changed: ReadonlyArray<A>
      readonly reuse: ReadonlyArray<typeof Reuse.Type>
    }

export const listChanges = <S extends Schema.Top>(
  schema: S,
  key: (row: S["Type"]) => string | number,
) => {
  type A = S["Type"]

  const equivalent = Schema.toEquivalence(schema)
  const same = (left: A, right: A) => left === right || equivalent(left, right)

  return <E, R>(lists: Stream.Stream<ReadonlyArray<A>, E, R>) =>
    lists.pipe(
      Stream.mapAccum(
        (): ReadonlyArray<A> | null => null,
        (previous, next): readonly [ReadonlyArray<A>, ReadonlyArray<ListChange<A>>] => {
          if (previous === null) return [next, [next]]

          let prefix = 0

          while (
            prefix < previous.length &&
            prefix < next.length &&
            same(Arr.getUnsafe(previous, prefix), Arr.getUnsafe(next, prefix))
          )
            prefix++

          if (prefix === next.length && prefix === previous.length) return [previous, []]

          const changed: A[] = []
          const reuse: Array<{ from: number; end: number; after: number }> = []
          let positions: Map<string | number, number> | undefined

          if (prefix) reuse.push({ from: 0, end: prefix, after: 0 })

          for (let at = prefix; at < next.length; at++) {
            const row = Arr.getUnsafe(next, at)
            let from = at
            const old = previous[at]

            if (old === undefined || !same(old, row)) {
              if (old !== undefined && key(old) === key(row)) {
                changed.push(row)
                continue
              }

              if (!positions) {
                positions = new Map()

                for (let i = prefix; i < previous.length; i++)
                  positions.set(key(Arr.getUnsafe(previous, i)), i)
              }

              const index = positions.get(key(row))

              if (index === undefined || !same(Arr.getUnsafe(previous, index), row)) {
                changed.push(row)
                continue
              }

              from = index
            }

            const last = reuse.at(-1)

            if (last && last.end === from && last.after === changed.length) last.end++
            else reuse.push({ from, end: from + 1, after: changed.length })
          }

          return [next, [reuse.length ? { changed, reuse } : next]]
        },
      ),
    )
}

export const listValues = <A, E, R>(changes: Stream.Stream<ListChange<A>, E, R>) =>
  changes.pipe(
    Stream.mapAccum(
      (): ReadonlyArray<A> => [],
      (previous, change) => {
        if (!("reuse" in change)) return [change, [change]] as const
        const next: A[] = []
        let index = 0

        for (const { from, end, after } of change.reuse) {
          while (index < after) next.push(Arr.getUnsafe(change.changed, index++))

          for (let i = from; i < end; i++) next.push(Arr.getUnsafe(previous, i))
        }

        while (index < change.changed.length) next.push(Arr.getUnsafe(change.changed, index++))

        return [next, [next]] as const
      },
    ),
  )
