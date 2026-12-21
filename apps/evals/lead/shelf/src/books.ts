export interface Book {
  readonly id: number
  readonly title: string
  readonly author: string
  readonly notes: string
  readonly cover: string | null
  readonly added: string
  readonly finished: string | null
}

export const byTitle = (books: ReadonlyArray<Book>) =>
  [...books].sort((a, b) => a.title.localeCompare(b.title))

export const byAuthor = (books: ReadonlyArray<Book>) =>
  [...books].sort((a, b) => (a.author < b.author ? -1 : a.author > b.author ? 1 : 0))

export const addBook = (books: ReadonlyArray<Book>, book: Omit<Book, "id">) => [
  ...books,
  { ...book, id: Math.max(0, ...books.map(({ id }) => id)) + 1 },
]

export const deleteBook = (books: ReadonlyArray<Book>, id: number) =>
  books.filter((book) => book.id !== id)
