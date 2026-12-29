import { Effect } from "effect"
import { SqlClient } from "effect/sql"

const NO_REPORT = ',"report":{"_tag":"NoReport"}'

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    UPDATE event SET payload = replace(payload, ${NO_REPORT}, '')
    WHERE instr(payload, ${NO_REPORT}) > 0
  `
  yield* sql`
    UPDATE thread_turn SET context = replace(context, ${NO_REPORT}, '')
    WHERE instr(context, ${NO_REPORT}) > 0
  `
  yield* sql`ALTER TABLE thread DROP COLUMN changed`
})
