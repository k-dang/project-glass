import { defineRule } from "vite-plus/lint/plugins"
import { isTest, projectPath } from "./paths.ts"

const renderer = "apps/desktop/src/renderer/"

export const sharedButtons = defineRule({
  meta: {
    type: "suggestion",
    schema: [],
    messages: {
      button:
        'Use a components/ui part instead of a raw <button>: Toggle for a pressed control, CollapsibleTrigger for a fold, otherwise Button (variant="bare" keeps a look of your own).',
    },
  },
  create(context) {
    const filename = projectPath(context.filename)

    if (
      !filename.startsWith(renderer) ||
      filename.startsWith(`${renderer}components/ui/`) ||
      isTest(filename)
    )
      return {}

    return {
      JSXOpeningElement(node) {
        if (node.name.type === "JSXIdentifier" && node.name.name === "button")
          context.report({ node, messageId: "button" })
      },
    }
  },
})
