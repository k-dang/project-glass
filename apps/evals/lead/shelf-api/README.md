# shelf-api

The API that keeps book data for the shelf web page. It is served under `/api` on the page's own address. The page doesn't call it yet: it still keeps its own books in local storage.

- `src/books.ts`: the Book type and the stored books
- `src/server.ts`: `GET /api/books`

Run it with `npm start` and the tests with `npm test`. It needs Node 24 and no packages.
