import { type BackendEndpoint, TOKEN_PARAM } from "@glass/contracts"

const UNSAFE_SEGMENTS: ReadonlySet<string> = new Set(["", ".", ".."])

export const backendUrl = (
  endpoint: BackendEndpoint,
  route: string,
  segments: ReadonlyArray<string>,
) => {
  if (segments.some((segment) => UNSAFE_SEGMENTS.has(segment))) return null

  const url = new URL(
    `${route}/${segments.map(encodeURIComponent).join("/")}`,
    endpoint.url.replace(/^ws/, "http"),
  )

  url.searchParams.set(TOKEN_PARAM, endpoint.token)

  return url.href
}
