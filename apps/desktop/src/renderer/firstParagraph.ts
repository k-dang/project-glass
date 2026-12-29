import { fromMarkdown } from "mdast-util-from-markdown"

type Node = ReturnType<typeof fromMarkdown>["children"][number]

const wordsOf = (node: Node): string => {
  if (node.type === "list" || node.type === "listItem" || node.type === "blockquote") {
    return node.children.map(wordsOf).join(" ")
  }

  if ("children" in node) return node.children.map(wordsOf).join("")

  if ("value" in node) return node.value

  if ("alt" in node) return node.alt ?? ""

  return " "
}

export const firstParagraph = (markdown: string, fallback?: "first-block") => {
  const { children } = fromMarkdown(markdown)

  const block =
    children.find(({ type }) => type === "paragraph") ??
    (fallback === "first-block" ? children[0] : undefined)

  return block === undefined ? "" : wordsOf(block).replaceAll(/\s+/g, " ").trim()
}
