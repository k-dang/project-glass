import type { Book } from "./books.ts"

const buildIndex = (books: ReadonlyArray<Book>) =>
  books.map((book) => ({ book, text: `${book.title} ${book.author}`.toLowerCase() }))

export const search = (books: ReadonlyArray<Book>, query: string) =>
  buildIndex(books)
    .filter(({ text }) => text.includes(query.toLowerCase()))
    .map(({ book }) => book)
