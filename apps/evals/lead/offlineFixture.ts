export const serviceWorker = `const PAGE = "shelf-page-1"
const COVERS = "shelf-covers"
const MOST_COVERS = 500

const PAGE_FILES = [
  "./",
  "./index.html",
  "./src/books.ts",
  "./src/export.ts",
  "./src/main.ts",
  "./src/offline.ts",
  "./src/page.ts",
  "./src/search.ts",
  "./src/storage.ts",
  "./src/styles.css",
  "./src/theme.ts",
]

const savePage = async () => {
  const cache = await caches.open(PAGE)
  await cache.addAll(PAGE_FILES)
  await self.skipWaiting()
}

const removeOldPages = async () => {
  for (const name of await caches.keys())
    if (name.startsWith("shelf-page-") && name !== PAGE) await caches.delete(name)

  await self.clients.claim()
}

const trimCovers = async (cache) => {
  const saved = await cache.keys()

  for (const oldest of saved.slice(0, Math.max(0, saved.length - MOST_COVERS)))
    await cache.delete(oldest)
}

const saveCover = async (cache, url) => {
  // Covers come from other sites, which rarely allow reading them, so save them unread.
  const cover = await fetch(url, { mode: "no-cors" })
  await cache.put(url, cover.clone())
  await trimCovers(cache)

  return cover
}

const saveCovers = async (urls) => {
  const cache = await caches.open(COVERS)

  for (const url of urls)
    if ((await cache.match(url)) === undefined) await saveCover(cache, url).catch(() => {})
}

const coverFor = async (request) => {
  const cache = await caches.open(COVERS)

  try {
    return await saveCover(cache, request.url)
  } catch (error) {
    const saved = await cache.match(request.url)
    if (saved !== undefined) return saved

    throw error
  }
}

const pageFor = async (request) => {
  const cache = await caches.open(PAGE)

  try {
    const fresh = await fetch(request)
    if (fresh.ok) await cache.put(request, fresh.clone())

    return fresh
  } catch (error) {
    const saved = await cache.match(request, { ignoreSearch: true })
    if (saved !== undefined) return saved

    throw error
  }
}

self.addEventListener("install", (event) => event.waitUntil(savePage()))

self.addEventListener("activate", (event) => event.waitUntil(removeOldPages()))

self.addEventListener("message", (event) => event.waitUntil(saveCovers(event.data.covers)))

self.addEventListener("fetch", (event) => {
  const { request } = event

  if (request.method !== "GET") return

  if (request.destination === "image") event.respondWith(coverFor(request))
  else if (new URL(request.url).origin === self.location.origin)
    event.respondWith(pageFor(request))
})
`

export const offline = `import type { Book } from "./books.ts"

export const coversOf = (books: ReadonlyArray<Book>, page: string) => [
  ...new Set(books.flatMap(({ cover }) => (cover ? [new URL(cover, page).href] : []))),
]

export const keepOffline = async (books: ReadonlyArray<Book>) => {
  if (!("serviceWorker" in navigator)) return

  await navigator.serviceWorker.register("./sw.js")
  const { active } = await navigator.serviceWorker.ready

  active?.postMessage({ covers: coversOf(books, location.href) })
}
`
