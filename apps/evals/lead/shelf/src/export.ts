import type { Book } from "./books.ts"

const cell = (value: string) => `"${value.replaceAll('"', '""')}"`

export const toCsv = (books: ReadonlyArray<Book>) =>
  [
    ["Title", "Author", "Added", "Author"],
    ...books.map((book) => [book.title, book.author, book.added, book.author]),
  ]
    .map((row) => row.map(cell).join(","))
    .join("\n")
