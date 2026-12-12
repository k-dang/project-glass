import { defineRule, type ESTree } from "vite-plus/lint/plugins"
import { projectPath } from "./paths.ts"

const arbitrarySize = /(?<![\w-])text-\[\d*\.?\d+(?:px|rem)\]/

export const textSizes = defineRule({
  meta: {
    type: "suggestion",
    schema: [],
    messages: {
      arbitrary:
        "Use a font size from the theme scale instead of {{size}}. If none fits, add a --text-* token to @theme inline in apps/desktop/src/renderer/styles.css.",
    },
  },
  create(context) {
    if (!projectPath(context.filename).startsWith("apps/desktop/src/renderer/")) return {}

    const check = (node: ESTree.Node, text: string) => {
      const size = arbitrarySize.exec(text)?.[0]

      if (size) context.report({ node, messageId: "arbitrary", data: { size } })
    }

    return {
      Literal(node) {
        if (node.raw) check(node, node.raw)
      },
      TemplateElement(node) {
        check(node, node.value.raw)
      },
    }
  },
})
