import type { SqlClient, Statement } from "effect/sql"

export const saidDirectlySql = (sql: SqlClient.SqlClient, context: Statement.Fragment) => sql`(
  ${context} IS NULL
  OR json_extract(${context}, '$._tag') = 'DecisionAnswered'
  OR (
    json_extract(${context}, '$._tag') = 'QuestionAnswered'
    AND json_extract(${context}, '$.lead') IS NULL
  )
)`
