import {
  FilePage,
  type PageLocation,
  type PlaceTag,
  THREAD_FILES_PATH,
  TOKEN_PARAM,
  WebPage,
} from "@glass/contracts"
import { type BackendEndpoint, isLoopbackHost, THREAD_FILE_SCHEME } from "@glass/contracts/desktop"

export const rememberedKey = (threadId: string) => `glass.browserPane.${threadId}`

const encodedPath = (path: string) =>
  path.replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/")

export const threadFileAddress = (threadId: string, path: string) =>
  `${THREAD_FILE_SCHEME}://${threadId}/${encodedPath(path)}`

export const threadFileSource = (
  { url, token }: BackendEndpoint,
  place: PlaceTag,
  threadId: string,
  path: string,
  asOf: string | null,
) => {
  const source = new URL(
    `${THREAD_FILES_PATH}/${place}/${threadId}/${encodedPath(path)}`,
    url.replace(/^ws/, "http"),
  )

  source.searchParams.set(TOKEN_PARAM, token)

  // WARNING: Chromium replays a video it already loaded from the same address, even after the file changed.
  source.searchParams.set("as-of", asOf ?? "")

  return source.href
}

const threadFileOf = (url: URL) => {
  try {
    return { threadId: url.hostname, path: decodeURIComponent(url.pathname.slice(1)) }
  } catch {
    return null
  }
}

export const webAddress = (address: string | null) => {
  const url = address === null ? null : URL.parse(address)

  return url !== null && (url.protocol === "http:" || url.protocol === "https:") ? url : null
}

export const isLoopback = (address: string) => {
  const url = webAddress(address)

  return url !== null && isLoopbackHost(url.hostname)
}

export const addressOf = (typed: string) => {
  const text = typed.trim()

  if (text === "" || /\s/.test(text)) return null

  if (/^[a-z][\w+.-]*:/i.test(text) && !/^[^/]+:\d+(?:[/?#]|$)/.test(text)) {
    const url = URL.parse(text)

    return url !== null &&
      (webAddress(url.href) !== null ||
        url.protocol === `${THREAD_FILE_SCHEME}:` ||
        url.href === "about:blank")
      ? url.href
      : null
  }

  const host = /^(?:\[[^\]]*\]|[^/?#:]*)/.exec(text)?.[0].toLowerCase() ?? ""

  return URL.parse(`${isLoopbackHost(host) ? "http" : "https"}://${text}`)?.href ?? null
}

export const pageOf = (threadId: string, address: string): PageLocation | null => {
  const url = URL.parse(address)

  if (url === null || url.href === "about:blank") return null

  if (url.protocol === `${THREAD_FILE_SCHEME}:`) {
    const file = threadFileOf(url)

    return file?.threadId === threadId ? FilePage.make({ path: file.path }) : null
  }

  url.hash = ""

  return WebPage.make({ url: url.href })
}
