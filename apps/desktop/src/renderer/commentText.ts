import type { Nodes, PhrasingContent } from "mdast"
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

  for (const lineBreak of body.querySelectorAll("br")) lineBreak.replaceWith(" ")

  return body.textContent
}

const showsNoWords = (node: PhrasingContent) =>
  node.type === "html" ||
  node.type === "image" ||
  node.type === "imageReference" ||
  (node.type === "text" && node.value.trim() === "")

export const commentText = (body: string) => {
  const edits: Array<Edit> = []
  const nodes: Array<Nodes> = [fromMarkdown(body)]

  for (const node of nodes) {
    const from = node.position?.start.offset ?? 0
    const to = node.position?.end.offset ?? from

    if (node.type === "html") edits.push({ from, to, text: htmlText(node.value) })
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

      for (const child of node.children) nodes.push(child)
    }
  }

  let text = ""
  let at = 0

  for (const edit of edits.toSorted((a, b) => a.from - b.from || a.to - b.to)) {
    text += body.slice(at, edit.from) + edit.text
    at = edit.to
  }

  return (text + body.slice(at)).trim()
}
