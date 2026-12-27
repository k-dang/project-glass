import scrollbar from "./scrollbar.css?raw"

export const treeScrollbarCSS = `${scrollbar} :host { --trees-scrollbar-gutter-override: 12px; }`

export const diffScrollbarCSS = `${scrollbar} :host {
  --scrollbar-size: 8px;
  --scrollbar-inset: 1px;
  --diffs-scrollbar-gutter-override: 8px;
}`
