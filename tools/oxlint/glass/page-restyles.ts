import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { defineRule, type ESTree } from "vite-plus/lint/plugins"
import { projectPath } from "./paths.ts"

const renderer = "apps/desktop/src/renderer/"

const rendererPath = fileURLToPath(new URL("../../../" + renderer, import.meta.url))

const hasParent = /:has\(\)[^\s>+~,{};]*(?:\s*>\s*|\s+)(?:\*(?![\w.#[-])|:not\()/

const tailwindVariant = /(?<![\w-])(?:group-has-\S*|has-\S*:(?:\*{1,2}:|\[&[>_]+(?:\*|:not\())\S*)/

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
    if (!projectPath(context.filename).startsWith(renderer)) return {}

    const report = (node: ESTree.Node, selector: string | undefined) => {
      if (selector !== undefined)
        context.report({ node, messageId: "restyles", data: { selector } })
    }

    const check = (node: ESTree.Node, text: string) =>
      report(node, tailwindVariant.exec(text)?.[0] ?? restyledBy(text.replaceAll("_", " ")))

    return {
      ImportDeclaration(node) {
        const path = node.source.value.replace(/\?.*$/, "").replace(/^@\//, rendererPath)

        if (/^\.|^@\//.test(node.source.value) && path.endsWith(".css"))
          report(node, restyledBy(readFileSync(resolve(dirname(context.filename), path), "utf8")))
      },
      Literal(node) {
        if (node.raw) check(node, node.raw.slice(1, -1))
      },
      TemplateElement(node) {
        check(node, node.value.raw)
      },
    }
  },
})
