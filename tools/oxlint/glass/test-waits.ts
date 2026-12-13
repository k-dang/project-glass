import { defineRule, type ESTree } from "vite-plus/lint/plugins"
import { binding, importedPath } from "./imports.ts"
import { isTest, projectPath } from "./paths.ts"

const waitFor =
  /^(?:vitest|vite-plus\/test|@effect\/vitest)\.(?:vi|vitest)\.waitFor$|^global\.(?:vi|vitest)\.waitFor$/

const sleep = /^(?:effect\.Effect|effect\/Effect)\.sleep$|^(?:node:)?timers\/promises\.setTimeout$/

const timer = /^(?:global(?:\.(?:globalThis|window))?|(?:node:)?timers)\.setTimeout$/

function bodyExpression(body: ESTree.Node | null): ESTree.Node | null {
  if (!body) return null

  if (body.type !== "BlockStatement") return body

  if (body.body.length !== 1) return null
  const statement = body.body[0]

  if (statement?.type === "ExpressionStatement") return statement.expression

  if (statement?.type === "ReturnStatement") return statement.argument

  return null
}

function isSleepResolver(node: ESTree.CallExpression, source: Parameters<typeof binding>[0]) {
  let callback = node.arguments[0]

  if (callback?.type === "ArrowFunctionExpression" && callback.params.length === 0) {
    const expression = bodyExpression(callback.body)

    if (expression?.type !== "CallExpression" || expression.arguments.length !== 0) return false
    callback = expression.callee
  }

  if (callback?.type !== "Identifier") return false
  const variable = binding(source, callback)

  if (!variable) return false

  return variable.defs.some((definition) => {
    if (definition.type !== "Parameter") return false
    const executor = definition.node

    if (executor.type !== "ArrowFunctionExpression" && executor.type !== "FunctionExpression")
      return false
    const promise = executor.parent

    return (
      executor.params[0] === definition.name &&
      promise.type === "NewExpression" &&
      (promise.parent.type === "AwaitExpression" || promise.parent.type === "YieldExpression") &&
      bodyExpression(executor.body) === node &&
      promise.callee.type === "Identifier" &&
      promise.callee.name === "Promise" &&
      importedPath(source, promise.callee) === "global.Promise"
    )
  })
}

const HOST_BUNDLE = "GLASS_AGENT_HOST_BUNDLE"

const backendStarters = ["startBackend", "threadsFixture", "threadsFixtureWith"]

function isReference(node: ESTree.IdentifierReference | ESTree.Node) {
  const parent = node.parent

  if (!parent) return false

  switch (parent.type) {
    case "VariableDeclarator":
      return parent.init === node
    case "MemberExpression":
      return parent.object === node || parent.computed
    case "Property":
      return parent.value === node
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
    case "FunctionDeclaration":
      return false
    default:
      return true
  }
}

function propertyKey(node: ESTree.Node) {
  if (node.type !== "Property" || node.computed) return null

  if (node.key.type === "Identifier") return node.key.name

  return node.key.type === "Literal" ? String(node.key.value) : null
}

function topLevelName(node: ESTree.Node) {
  let current = node

  while (current.parent && current.parent.type !== "Program") current = current.parent

  if (current.type === "FunctionDeclaration") return current.id?.name ?? null

  const declaration = current.type === "ExportNamedDeclaration" ? current.declaration : current

  if (declaration?.type !== "VariableDeclaration") return null
  const [declarator] = declaration.declarations

  return declarator?.id.type === "Identifier" ? declarator.id.name : null
}

function isItEffect(node: ESTree.Node): boolean {
  if (node.type === "CallExpression") return isItEffect(node.callee)

  if (node.type !== "MemberExpression" || node.computed) return false

  if (node.object.type === "Identifier")
    return (
      node.object.name === "it" &&
      node.property.type === "Identifier" &&
      node.property.name === "effect"
    )

  return isItEffect(node.object)
}

function testClockTest(node: ESTree.Node) {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === "CallExpression" && isItEffect(current.callee)) return current
  }

  return null
}

export const testWaits = defineRule({
  meta: {
    type: "problem",
    schema: [],
    messages: {
      wait: "Use {{helper}} instead of direct vi.waitFor (the default stops after 1s).",
      sleep:
        "Wait for an observable event or use {{helper}} instead of a sequencing sleep. For deadlines, fork the work and advance TestClock after it is stuck.",
      testClockBackend:
        "This it.effect test starts a live backend, and TestClock freezes every wait inside it: retries, timeouts, and shutdown. Use it.live and hold the deadline on a gate the test opens (gateDeadline in apps/server/test/deadlines.ts).",
    },
  },
  create(context) {
    const filename = projectPath(context.filename)

    if (!isTest(filename)) return {}

    const helper = filename.startsWith("apps/desktop/")
      ? "Testing Library's waitFor in DOM tests, or eventually from apps/desktop/test/eventually.ts without a DOM,"
      : "eventually from apps/server/test/eventually.ts"

    if (
      filename === "apps/desktop/test/eventually.ts" ||
      filename === "apps/server/test/eventually.ts"
    )
      return {}

    const backends = new Set(backendStarters)

    const references: Array<{
      readonly name: string
      readonly owner: string | null
      readonly test: ESTree.Node | null
    }> = []

    return {
      Property(node) {
        if (propertyKey(node) !== HOST_BUNDLE) return
        const name = topLevelName(node)

        if (name !== null) backends.add(name)
      },
      Identifier(node) {
        if (!isReference(node)) return

        references.push({ name: node.name, owner: topLevelName(node), test: testClockTest(node) })
      },
      "Program:exit"() {
        for (let grew = true; grew;) {
          grew = false

          for (const { name, owner } of references) {
            if (owner === null || backends.has(owner) || !backends.has(name)) continue
            backends.add(owner)
            grew = true
          }
        }

        const reported = new Set<ESTree.Node>()

        for (const { name, test } of references) {
          if (test === null || !backends.has(name) || reported.has(test)) continue
          reported.add(test)
          context.report({ node: test, messageId: "testClockBackend" })
        }
      },
      CallExpression(node) {
        const path = importedPath(context.sourceCode, node.callee)

        if (!path) return

        if (waitFor.test(path)) {
          context.report({ node, messageId: "wait", data: { helper } })
        } else if (
          (sleep.test(path) &&
            (node.parent.type === "AwaitExpression" || node.parent.type === "YieldExpression")) ||
          (timer.test(path) && isSleepResolver(node, context.sourceCode))
        ) {
          context.report({ node, messageId: "sleep", data: { helper } })
        }
      },
    }
  },
})
