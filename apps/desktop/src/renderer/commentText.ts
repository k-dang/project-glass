import type { Definition, Nodes, PhrasingContent } from "mdast"
import { fromMarkdown } from "mdast-util-from-markdown"

interface Edit {
  readonly from: number
  readonly to: number
  readonly text: string
}

const altText = (alt: string | null | undefined) => (alt ? ` ${alt}` : "")

const htmlText = (html: string) => {
  const { body } = new DOMParser().parseFromString(html, "text/html")

  for (const image of body.querySelectorAll("img")) image.replaceWith(altText(image.alt))

  for (const ending of body.querySelectorAll(BLOCK_ENDS)) ending.after(" ")

  return body.textContent
}

const CHARACTER_REFERENCE = /(?<!\\)&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/gi

const BLOCK_ENDS =
  "br, p, div, pre, blockquote, li, dt, dd, td, th, summary, h1, h2, h3, h4, h5, h6"

const showsNoWords = (node: PhrasingContent) =>
  node.type === "html" ||
  node.type === "image" ||
  node.type === "imageReference" ||
  (node.type === "text" && node.value.trim() === "")

export const commentText = (body: string) => {
  const edits: Array<Edit> = []
  const nodes: Array<Nodes> = [fromMarkdown(body)]
  const definitions: Array<Definition> = []
  const linked = new Set<string>()

  for (const node of nodes) {
    const from = node.position?.start.offset ?? 0
    const to = node.position?.end.offset ?? from

    if (node.type === "html") edits.push({ from, to, text: htmlText(node.value) })
    else if (node.type === "definition") definitions.push(node)
    else if (node.type === "text")
      for (const { 0: reference, index } of body.slice(from, to).matchAll(CHARACTER_REFERENCE))
        edits.push({
          from: from + index,
          to: from + index + reference.length,
          text: htmlText(reference),
        })
    else if (node.type === "image" || node.type === "imageReference")
      edits.push({ from, to, text: altText(node.alt) })
    else if ("children" in node) {
      const isButton =
        (node.type === "link" || node.type === "linkReference") && node.children.every(showsNoWords)

      if (isButton)
        edits.push(
          { from, to: node.children[0]?.position?.start.offset ?? to, text: "" },
          { from: node.children.at(-1)?.position?.end.offset ?? to, to, text: "" },
        )
      else if (node.type === "linkReference") linked.add(node.identifier)

      for (const child of node.children) nodes.push(child)
    }
  }

  for (const { identifier, position } of definitions)
    if (position !== undefined && !linked.has(identifier))
      edits.push({
        from: position.start.offset ?? 0,
        to: position.end.offset ?? 0,
        text: "",
      })

  let text = ""
  let at = 0

  for (const edit of edits.toSorted((a, b) => a.from - b.from || a.to - b.to)) {
    text += body.slice(at, edit.from) + edit.text
    at = edit.to
  }

  return (text + body.slice(at)).trim()
}
