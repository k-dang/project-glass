import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { defineRule, type ESTree } from "vite-plus/lint/plugins"
import { projectPath } from "./paths.ts"

const hasParent = /:has\(\)[^\s>+~,{};]*(?:\s*>\s*|\s+)(?:\*(?![\w.#[-])|:not\()/

const tailwindVariant =
  /(?<![\w-])(?:group-has-[^\s"'`]*|has-[^\s"'`]*:(?:\*{1,2}:|\[&[>_]+(?:\*|:not\())[^\s"'`]*)/

const emptyHas = (css: string) => {
  let result = ""
  let end = 0

  for (;;) {
    const start = css.indexOf(":has(", end)

    if (start === -1) return result + css.slice(end)
    result += css.slice(end, start) + ":has()"
    end = start + ":has(".length

    for (let depth = 1; depth > 0 && end < css.length; end++) {
      if (css[end] === "(") depth++
      else if (css[end] === ")") depth--
    }
  }
}

const restyledBy = (css: string) =>
  hasParent.exec(emptyHas(css.replaceAll(/\/\*[\s\S]*?\*\//g, "")))?.[0]

export const pageRestyles = defineRule({
  meta: {
    type: "problem",
    schema: [],
    messages: {
      restyles:
        "`{{selector}}` puts :has() on the parent of a * or :not() selector, so Chromium restyles the whole page each time any element is inserted. Style from a prop or an in-* variant, name the child, or add a flat @custom-variant like row-action-focused in apps/desktop/src/renderer/styles.css.",
    },
  },
  create(context) {
    if (!projectPath(context.filename).startsWith("apps/desktop/src/renderer/")) return {}

    const report = (node: ESTree.Node, selector: string | undefined) => {
      if (selector !== undefined)
        context.report({ node, messageId: "restyles", data: { selector } })
    }

    const check = (node: ESTree.Node, text: string) =>
      report(node, tailwindVariant.exec(text)?.[0] ?? restyledBy(text.replaceAll("_", " ")))

    return {
      ImportDeclaration(node) {
        const path = node.source.value.replace(/\?.*$/, "")

        if (path.startsWith(".") && path.endsWith(".css"))
          report(node, restyledBy(readFileSync(join(dirname(context.filename), path), "utf8")))
      },
      Literal(node) {
        if (node.raw) check(node, node.raw)
      },
      TemplateElement(node) {
        check(node, node.value.raw)
      },
    }
  },
})
