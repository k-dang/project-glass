import { defineRule, type ESTree } from "vite-plus/lint/plugins"
import { projectPath } from "./paths.ts"

export const groupHas = defineRule({
  meta: {
    type: "problem",
    schema: [],
    messages: {
      groupHas:
        "Tailwind's group-has-* makes Chromium restyle the whole page each time any element is inserted. Style from a prop or an in-* variant, or add a flat @custom-variant in apps/desktop/src/renderer/styles.css.",
    },
  },
  create(context) {
    if (!projectPath(context.filename).startsWith("apps/desktop/src/renderer/")) return {}

    const check = (node: ESTree.Node, text: string) => {
      if (text.includes("group-has-")) context.report({ node, messageId: "groupHas" })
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
