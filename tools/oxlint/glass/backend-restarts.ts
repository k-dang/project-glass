import { defineRule } from "vite-plus/lint/plugins"
import { importedPath } from "./imports.ts"
import { isTest, projectPath } from "./paths.ts"

const HARNESS = "apps/server/test/harness.ts"

const harness = /(?:^|\/)harness(?:\.ts)?$/

const startBackend = /(?:^|\/)harness(?:\.ts)?\.startBackend$/

export const backendRestarts = defineRule({
  meta: {
    type: "problem",
    schema: [],
    messages: {
      home: "Start a backend in a Glass home the test holds with restartableBackend from apps/server/test/harness.ts: its restart stops the running backend first and keeps the clock and deadlines the first start had.",
    },
  },
  create(context) {
    const filename = projectPath(context.filename)

    if (!isTest(filename) || filename === HARNESS) return {}

    const importsHarness = context.sourceCode.ast.body.some(
      (statement) => statement.type === "ImportDeclaration" && harness.test(statement.source.value),
    )

    if (!importsHarness) return {}

    return {
      CallExpression(node) {
        const home = node.arguments[1]

        if (!home || (home.type === "Identifier" && home.name === "undefined")) return

        const path = importedPath(context.sourceCode, node.callee)

        if (path && startBackend.test(path)) context.report({ node, messageId: "home" })
      },
    }
  },
})
