import assert from "node:assert/strict"
import { test } from "node:test"
import { addBook, byTitle, deleteBook } from "../src/books.ts"
import { toCsv } from "../src/export.ts"
import { renderPage } from "../src/page.ts"
import { search } from "../src/search.ts"

const dune = {
  title: "Dune",
  author: "Frank Herbert",
  notes: "",
  cover: "covers/dune.jpg",
  added: "2026-01-02",
  finished: null,
}

const emma = {
  title: "Emma",
  author: "Jane Austen",
  notes: "",
  cover: null,
  added: "2026-01-03",
  finished: "2026-02-01",
}

const books = addBook(addBook([], emma), dune)

test("sorts by title", () => {
  assert.deepEqual(
    byTitle(books).map(({ title }) => title),
    ["Dune", "Emma"],
  )
})

test("searches titles and authors", () => {
  assert.equal(search(books, "herbert")[0]?.title, "Dune")
  assert.equal(search(books, "emma")[0]?.title, "Emma")
})

test("deletes a book", () => {
  assert.equal(deleteBook(books, 1).length, 1)
})

test("exports every book", () => {
  assert.equal(toCsv(books).split("\n").length, 3)
})

test("shows each book", () => {
  assert.match(renderPage(books, { query: "" }), /covers\/dune\.jpg/)
})
