import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`DELETE FROM event WHERE kind = 'ChecksPassed'`

  // WARNING: SQLite gives the highest deleted id to the next Event, which a cursor already there would skip.
  yield* sql`
    UPDATE subscription
    SET delivered_through = MIN(delivered_through, (SELECT COALESCE(MAX(id), 0) FROM event))
  `

  yield* sql`DELETE FROM subscription WHERE kinds = '["ChecksPassed"]'`
  yield* sql`
    UPDATE subscription SET kinds = (
      SELECT json_group_array(value) FROM json_each(subscription.kinds)
      WHERE value <> 'ChecksPassed'
    )
    WHERE EXISTS (SELECT 1 FROM json_each(kinds) WHERE value = 'ChecksPassed')
  `

  const eventsLeft = sql`
    SELECT json_group_array(json(logged.value))
    FROM json_each(told.value, '$.events') AS logged
    WHERE json_extract(logged.value, '$.event._tag') <> 'ChecksPassed'
  `

  yield* sql`
    UPDATE thread_turn SET context = json_set(context, '$.subscriptions', json((
      SELECT json_group_array(json_set(told.value, '$.events', json((${eventsLeft}))))
      FROM json_each(thread_turn.context, '$.subscriptions') AS told
      WHERE json_array_length((${eventsLeft})) > 0
    )))
    WHERE json_extract(context, '$._tag') = 'Update'
      AND EXISTS (
        SELECT 1
        FROM json_each(context, '$.subscriptions') AS told,
          json_each(told.value, '$.events') AS logged
        WHERE json_extract(logged.value, '$.event._tag') = 'ChecksPassed'
      )
  `
})
