import { assert, it } from "@effect/vitest"
import { ListChange, listChanges, listValues, ToDo } from "@glass/contracts"
import { Effect, Schema, Stream } from "effect"

const changes = listChanges(ToDo, ({ id }) => id)

const todo = (id: number, done = false, notes = "") =>
  new ToDo({ id, done, title: String(id), notes })

it.effect(
  "sends only changed rows and reuses the others across moves, insertions and deletions",
  () =>
    Effect.gen(function* () {
      const initial = Array.from({ length: 100 }, (_, i) => todo(i))

      const edited = initial.map((row) => (row.id === 50 ? todo(row.id, false, "Edited") : row))

      const completed = [...edited.slice(1), todo(0, true)]
      const inserted = [todo(100), ...completed.slice(1)]
      const moved = [todo(0, true), ...inserted.slice(0, -1)]

      const wire = yield* Stream.make(
        initial,
        initial.map(({ id }) => todo(id)),
        edited,
        completed,
        inserted,
        moved,
        [],
      ).pipe(changes, Stream.runCollect)

      assert.deepStrictEqual(
        wire.map((value) => ("changed" in value ? value.changed.length : value.length)),
        [100, 1, 1, 1, 0, 0],
      )

      const schema = Schema.fromJsonString(ListChange(ToDo))

      const encode = Schema.encodeSync(schema)
      const decode = Schema.decodeSync(schema)

      const lists = yield* Stream.fromIterable(wire).pipe(
        Stream.map((value) => decode(encode(value))),
        listValues,
        Stream.runCollect,
      )

      assert.deepStrictEqual(lists, [initial, edited, completed, inserted, moved, []])
      assert.strictEqual(lists[0]?.[2], lists[4]?.[2])
    }),
)

it.effect("replaces stale rows with the reconnect snapshot after a failed watch", () =>
  Effect.gen(function* () {
    const first = Stream.make([todo(1), todo(2)], [todo(2)]).pipe(
      changes,
      Stream.concat(Stream.fail("offline")),
    )

    const lists = yield* first.pipe(
      Stream.catch(() => Stream.make([todo(3)], [todo(3), todo(4)]).pipe(changes)),
      listValues,
      Stream.runCollect,
    )

    assert.deepStrictEqual(
      lists.map((rows) => rows.map((row) => row.id)),
      [[1, 2], [2], [3], [3, 4]],
    )
  }),
)
