import { byTitle, deleteBook } from "./books.ts"
import { renderPage } from "./page.ts"
import { search } from "./search.ts"
import { loadBooks, saveBooks } from "./storage.ts"

const root = document.querySelector("#shelf")!

let books = loadBooks()

let query = ""

const show = () => {
  root.innerHTML = renderPage(byTitle(search(books, query)), { query })
}

root.addEventListener("input", (event) => {
  query = (event.target as HTMLInputElement).value
  show()
})

root.addEventListener("click", (event) => {
  const id = (event.target as HTMLElement).dataset["delete"]

  if (id === undefined) return

  books = deleteBook(books, Number(id))
  saveBooks(books)
  show()
})

show()
