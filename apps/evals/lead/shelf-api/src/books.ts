export interface Book {
  readonly id: number
  readonly title: string
  readonly author: string
}

const books: ReadonlyArray<Book> = [
  { id: 1, title: "Dune", author: "Frank Herbert" },
  { id: 2, title: "Emma", author: "Jane Austen" },
]

export const listBooks = () => books
