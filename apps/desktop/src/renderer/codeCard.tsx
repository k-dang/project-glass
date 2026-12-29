import type { CodeViewReactOptions } from "@pierre/diffs/react"
import type { ReactNode } from "react"

import scrollbarCSS from "./scrollbar.css?raw"

const HEADER_HEIGHT = 44

const WRAPPED_PADDING_BOTTOM = 0

const diffScrollbarCSS = `${scrollbarCSS} :host {
  --scrollbar-size: 8px;
  --scrollbar-inset: 1px;
  --diffs-scrollbar-gutter-override: 8px;
}`

type CodeOptions = CodeViewReactOptions<undefined, undefined>

export const lineOptions = (
  wrap: boolean,
): Pick<CodeOptions, "overflow" | "unsafeCSS" | "itemMetrics" | "stickyHeaders"> => ({
  stickyHeaders: true,
  overflow: wrap ? "wrap" : "scroll",
  itemMetrics: wrap
    ? { diffHeaderHeight: HEADER_HEIGHT, paddingBottom: WRAPPED_PADDING_BOTTOM }
    : { diffHeaderHeight: HEADER_HEIGHT },
  unsafeCSS: wrap
    ? `[data-code] { scrollbar-width: none; } [data-code], [data-diff-type=split] { padding-bottom: ${WRAPPED_PADDING_BOTTOM}px; }`
    : diffScrollbarCSS,
})

export const codeCardOptions: CodeOptions = lineOptions(true)

export const stickyHeaderClassName = "[&_diffs-container]:overflow-clip"

export const codeCardClassName = `${stickyHeaderClassName} [&_diffs-container]:rounded-lg [&_diffs-container]:ring-1 [&_diffs-container]:ring-border`

export function CodeCardHeader(props: { children: ReactNode }) {
  return (
    <div
      style={{ height: HEADER_HEIGHT }}
      className="flex items-center gap-3 rounded-t-lg border-b bg-muted px-3 text-sm"
    >
      {props.children}
    </div>
  )
}
