import assert from "node:assert/strict"
import { test } from "node:test"
import { listBooks } from "../src/books.ts"

test("lists every book", () => {
  assert.deepEqual(
    listBooks().map(({ title }) => title),
    ["Dune", "Emma"],
  )
})
