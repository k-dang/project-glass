import { defineRule, type ESTree } from "vite-plus/lint/plugins"
import { binding, importedPath, literalString } from "./imports.ts"
import { isTest, projectPath } from "./paths.ts"

const sequentialByDefault =
  /^(?:effect\.Effect|effect\/Effect)\.(forEach|all|filter|partition|validate|replicateEffect|filterMapEffect)$/

function declaresConcurrency(node: ESTree.ObjectExpression) {
  return node.properties.some(
    (property) =>
      property.type === "SpreadElement" ||
      (property.type === "Property" &&
        (property.computed
          ? literalString(property.key)
          : property.key.type === "Identifier"
            ? property.key.name
            : literalString(property.key)) === "concurrency"),
  )
}

function setsConcurrency(
  node: ESTree.Node,
  source: Parameters<typeof binding>[0],
  seen = new Set<ESTree.Node>(),
): boolean {
  if (seen.has(node)) return false
  seen.add(node)

  if (node.type === "ObjectExpression") return declaresConcurrency(node)

  if (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression")
    return setsConcurrency(node.expression, source, seen)

  if (node.type !== "Identifier") return false

  return (
    binding(source, node)?.defs.some(
      (definition) =>
        definition.node.type === "VariableDeclarator" &&
        definition.node.init !== null &&
        setsConcurrency(definition.node.init, source, seen),
    ) ?? false
  )
}

export const effectConcurrency = defineRule({
  meta: {
    type: "problem",
    schema: [],
    messages: {
      missing:
        "Effect.{{name}} runs one item at a time unless you pass `concurrency`. Add `{ concurrency: 1 }` when order, a lock, or a transaction needs it, or `{ concurrency: <limit> }` when the items are independent I/O.",
    },
  },
  create(context) {
    const filename = projectPath(context.filename)

    if (!filename.startsWith("apps/server/src/") || isTest(filename)) return {}

    return {
      CallExpression(node) {
        const name = importedPath(context.sourceCode, node.callee)?.match(sequentialByDefault)?.[1]

        if (!name) return

        if (!node.arguments.some((argument) => setsConcurrency(argument, context.sourceCode)))
          context.report({ node, messageId: "missing", data: { name } })
      },
    }
  },
})
