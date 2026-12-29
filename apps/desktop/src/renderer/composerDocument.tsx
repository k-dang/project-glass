import { mapMentions, mentionLink, mentionsIn } from "@glass/contracts"
import { type Editor, type JSONContent, Node } from "@tiptap/core"
import { type Fragment, type Node as ProseMirrorNode, type Schema, Slice } from "@tiptap/pm/model"
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react"
import { WrittenComment } from "./CommentChip"
import type { Range } from "./composerPicker"
import { MentionChip, mentionLabel } from "./MentionChip"
import { WrittenQuote } from "./QuoteChip"

export const CHIP = "￼"

const LINK_ATTRIBUTE = "data-message-link"

export const Mention = Node.create({
  name: "mention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,

  addAttributes: () => ({
    link: {
      default: "",
      parseHTML: (element) => element.getAttribute(LINK_ATTRIBUTE),
      renderHTML: ({ link }) => ({ [LINK_ATTRIBUTE]: link }),
    },
  }),

  parseHTML: () => [
    {
      tag: `span[${LINK_ATTRIBUTE}]`,
      getAttrs: (element) =>
        mentionsIn(element.getAttribute(LINK_ATTRIBUTE) ?? "").length === 1 ? null : false,
    },
  ],

  renderHTML: ({ node, HTMLAttributes }) => {
    const mentioned = mentionsIn(node.attrs.link)[0]

    return ["span", HTMLAttributes, mentioned === undefined ? "" : mentionLabel(mentioned)]
  },

  addNodeView: () => ReactNodeViewRenderer(MentionView, { as: "span" }),
})

function MentionView({ node, editor, updateAttributes, deleteNode }: ReactNodeViewProps) {
  const mentioned = mentionsIn(node.attrs.link)[0]

  if (mentioned?.kind === "quote")
    return (
      <NodeViewWrapper as="span">
        <WrittenQuote
          quote={mentioned}
          onComment={(comment) =>
            updateAttributes({ link: mentionLink({ ...mentioned, comment }) })
          }
          messageBox={() => editor.view.dom}
        />
      </NodeViewWrapper>
    )

  if (mentioned?.kind === "comment")
    return (
      <NodeViewWrapper as="span">
        <WrittenComment
          quoted={mentioned.quoted}
          onRemove={deleteNode}
          messageBox={() => editor.view.dom}
        />
      </NodeViewWrapper>
    )

  return (
    <NodeViewWrapper as="span">
      {mentioned !== undefined && <MentionChip mentioned={mentioned} className="bg-muted" />}
    </NodeViewWrapper>
  )
}

export const toContent = (message: string): JSONContent => ({
  type: "doc",
  content: message.split("\n").map((line) => {
    const content = mapMentions<JSONContent>(line, {
      text: (text) => ({ type: "text", text }),
      mention: (_mentioned, _key, link) => ({ type: Mention.name, attrs: { link } }),
    })

    return content.length === 0
      ? { type: "paragraph" }
      : { type: "paragraph", content: [...content] }
  }),
})

export const toMessage = (content: Fragment) =>
  content.textBetween(0, content.size, "\n", (chip) => chip.attrs.link)

export const chipText = (doc: ProseMirrorNode) => doc.textBetween(0, doc.content.size, "\n", CHIP)

export const pastedSlice = (schema: Schema, text: string) =>
  new Slice(schema.nodeFromJSON(toContent(text.replaceAll(/\r\n?/g, "\n"))).content, 1, 1)

export const holdsChips = (data: DataTransfer | null) =>
  data?.getData("text/html").includes(`${LINK_ATTRIBUTE}=`) === true

export const insertChip = (editor: Editor, { from, to }: Range, link: string) => {
  const before = editor.state.doc.resolve(from).nodeBefore
  const after = editor.state.doc.resolve(to).nodeAfter
  const spaceBefore = before !== null && !/\s$/.test(before.text ?? "")
  const spaceAfter = !/^\s/.test(after?.text ?? "")

  editor
    .chain()
    .focus()
    .insertContentAt({ from, to }, [
      ...(spaceBefore ? [{ type: "text", text: " " }] : []),
      { type: Mention.name, attrs: { link } },
      ...(spaceAfter ? [{ type: "text", text: " " }] : []),
    ])
    .setTextSelection(from + (spaceBefore ? 3 : 2))
    .run()
}
