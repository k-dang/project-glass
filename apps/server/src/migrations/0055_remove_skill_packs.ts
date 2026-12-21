import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`DROP TABLE thread_skill_pack`
  yield* sql`DROP TABLE skill_pack`
  yield* sql`DROP TABLE skill_pack_file`
  yield* sql`DROP TABLE skill_pack_skill`
  yield* sql`DROP TABLE skill_pack_pin`
})
