import type { Book } from "./books.ts"

const BOOKS = "shelf.books"

export const loadBooks = (): ReadonlyArray<Book> => JSON.parse(localStorage.getItem(BOOKS) ?? "[]")

export const saveBooks = (books: ReadonlyArray<Book>) =>
  localStorage.setItem(BOOKS, JSON.stringify(books))
