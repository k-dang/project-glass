import { Schema } from "effect"
import { referenceText } from "./pullRequest"
import { parsePullRequestReference } from "./pullRequestUrl"

export const burstCounter = (limit: number, windowMs: number) => {
  const windows = new Map<string, { start: number; count: number }>()

  return (key: string, atMs: number): boolean => {
    let current = windows.get(key)

    if (current === undefined || atMs - current.start >= windowMs) {
      for (const [other, { start }] of windows) if (atMs - start >= windowMs) windows.delete(other)

      current = { start: atMs, count: 0 }
      windows.set(key, current)
    }

    current.count++

    return current.count === limit
  }
}

export const DiagnosticPullRequest = Schema.String.check(
  Schema.makeFilter((key) => {
    const ref = parsePullRequestReference(key)

    return ref !== null && referenceText(ref) === key
  }),
)

export const Remounting = Schema.TaggedStruct("Remounting", {
  component: Schema.Literals([
    "Composer",
    "OpenThread",
    "InboxThreadDetail",
    "PullRequestPage",
    "ThreadViews",
  ]),
  key: Schema.NullOr(Schema.Union([Schema.String.check(Schema.isUUID()), DiagnosticPullRequest])),
  mounts: Schema.Int,
  windowMs: Schema.Int,
})

export const RendererError = Schema.TaggedStruct("RendererError", {
  kind: Schema.Literals(["error", "unhandledrejection"]),
  name: Schema.Literals([
    "TypeError",
    "RangeError",
    "SyntaxError",
    "ReferenceError",
    "DOMException",
    "Error",
    "NotAnError",
  ]),
  line: Schema.optional(Schema.Int),
  column: Schema.optional(Schema.Int),
})

export const RendererEvent = Schema.Union([Remounting, RendererError])

export type RendererEvent = typeof RendererEvent.Type
