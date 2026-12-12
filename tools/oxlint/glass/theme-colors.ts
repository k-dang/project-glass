import { defineRule, type ESTree } from "vite-plus/lint/plugins"
import { projectPath } from "./paths.ts"

const palette =
  /\b(?:bg|text|border(?:-[xytrblse])?|ring|ring-offset|outline|fill|stroke|from|via|to|decoration|divide|shadow|accent|caret|placeholder)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-(?:50|[1-9]00|950)\b/

const exempt = new Set(["apps/desktop/src/renderer/leadMark.tsx"])

export const themeColors = defineRule({
  meta: {
    type: "problem",
    schema: [],
    messages: {
      palette:
        "{{name}} is a raw palette color, so it ignores the theme. Use a token from styles.css (added, modified, deleted, viewed, info, destructive…) or add one to every theme.",
    },
  },
  create(context) {
    const filename = projectPath(context.filename)

    if (
      !filename.startsWith("apps/desktop/src/renderer/") ||
      filename.startsWith("apps/desktop/src/renderer/components/ui/") ||
      exempt.has(filename)
    )
      return {}

    const check = (node: ESTree.Node, text: string) => {
      const match = palette.exec(text)

      if (match) context.report({ node, messageId: "palette", data: { name: match[0] } })
    }

    return {
      Literal(node) {
        check(node, String(node.value))
      },
      TemplateElement(node) {
        check(node, node.value.raw)
      },
    }
  },
})
