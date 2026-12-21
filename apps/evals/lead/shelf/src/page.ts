import type { Book } from "./books.ts"

export interface View {
  readonly query: string
}

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;")

const card = ({ id, author, notes, cover, finished }: Book) => `<li class="card">
    <img class="cover" src="${escape(cover ?? "")}" alt="" />
    <span>${escape(author)}</span> <span>${escape(notes)}</span>
    <span>${finished === null ? "Not finished" : "Finished"}</span>
    <button data-delete="${id}">Delete</button>
  </li>`

export const renderPage = (books: ReadonlyArray<Book>, { query }: View) => `
  <input class="search" value="${escape(query)}" placeholder="Search" />
  ${books.length === 0 ? "<p>Nothign here yet</p>" : `<ul>${books.map(card).join("")}</ul>`}`
