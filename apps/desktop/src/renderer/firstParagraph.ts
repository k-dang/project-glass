import { fromMarkdown } from "mdast-util-from-markdown"

type Node = ReturnType<typeof fromMarkdown>["children"][number]

const wordsOf = (node: Node): string => {
  if ("children" in node) return node.children.map(wordsOf).join("")

  if ("value" in node) return node.value

  if ("alt" in node) return node.alt ?? ""

  return " "
}

export const firstParagraph = (markdown: string) => {
  const paragraph = fromMarkdown(markdown).children.find(({ type }) => type === "paragraph")

  return paragraph === undefined ? "" : wordsOf(paragraph).replaceAll(/\s+/g, " ").trim()
}
