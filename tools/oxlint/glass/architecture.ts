import { defineRule, type ESTree } from "vite-plus/lint/plugins"
import { isBuiltin } from "node:module"
import { ResolverFactory } from "oxc-resolver"
import { isTest, projectPath } from "./paths.ts"
import { importedPath, literalString, propertyName } from "./imports.ts"

const resolver = new ResolverFactory({
  tsconfig: "auto",
  extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"],
  extensionAlias: { ".js": [".ts", ".tsx", ".js"], ".mjs": [".mts", ".mjs"] },
  conditionNames: ["import", "node", "default"],
  builtinModules: true,
})

const transportOwners = new Set([
  "bin.ts",
  "backend.ts",
  "server.ts",
  "handlers.ts",
  "access.ts",
  "agentHost.ts",
  "agentHost/handlers.ts",
  "agentHost/server.ts",
  "agentHost/serve.ts",
  "rpcSocket.ts",
  "LocalAgentHost.ts",
  "sandboxCalls.ts",
  "agentHost/HostGlassTools.ts",
  "mcp/server.ts",
  "mcp/mcpHttp.ts",
  "mcp/oauthHttp.ts",
  "mcp/GlassToolRelay.ts",
  "threadFilesHttp.ts",
  "sandboxTunnelHttp.ts",
  "tunnel.ts",
  "visualizationsHttp.ts",
])

const entryPoints = new Set([
  "bin.ts",
  "backend.ts",
  "server.ts",
  "handlers.ts",
  "access.ts",
  "agentHost.ts",
  "agentHost/handlers.ts",
  "agentHost/server.ts",
  "agentHost/serve.ts",
  "rpcSocket.ts",
  "mcp/server.ts",
])

const rpcContracts = new Set(["Rpc", "RpcGroup", "RpcSchema", "RpcMessage", "RpcClientError"])

const httpContracts = new Set(["HttpClientError", "HttpServerError", "HttpMethod"])

const mcpTransport = new Set(["McpServer", "McpProtocol"])

const outboundClients = new Set(["github/GitHubClient.ts", "HarnessReleases.ts"])

const httpClient = new Set([
  ...httpContracts,
  "FetchHttpClient",
  "HttpClient",
  "HttpClientRequest",
  "HttpClientResponse",
])

const semaphoreBindings = new Map<string, ReadonlySet<string>>([
  ["github/GitHubRequestPolicy.ts", new Set(["slots"])],
  ["PullRequestWorkspaces.ts", new Set(["slots"])],
  ["LocalSkills.ts", new Set(["reads"])],
  ["pullRequestJobs.ts", new Set(["backgroundSlots"])],
  ["Sandboxes.ts", new Set(["connectLock"])],
])

const lockedGitCommands = new Set(["fetch", "worktree"])

const gitPathFlags = new Set(["--git-dir", "-C"])

function gitCommand(node: ESTree.ArrayExpression): string | null {
  let index = 0

  for (;;) {
    const element = node.elements[index]
    const value = element ? literalString(element) : null

    if (value === null || !gitPathFlags.has(value)) return value
    index += 2
  }
}

type ImportNode =
  | ESTree.ImportDeclaration
  | ESTree.ExportNamedDeclaration
  | ESTree.ExportAllDeclaration

function typeOnly(node: ImportNode): boolean {
  if (node.type !== "ImportDeclaration") return node.exportKind === "type"

  return (
    node.importKind === "type" ||
    (node.specifiers.length > 0 &&
      node.specifiers.every((s) => s.type === "ImportSpecifier" && s.importKind === "type"))
  )
}

function runtimeNames(node: ESTree.Node): ReadonlyArray<string> | null {
  if (
    (node.type !== "ImportDeclaration" && node.type !== "ExportNamedDeclaration") ||
    node.specifiers.length === 0
  )
    return null
  const names: Array<string> = []

  for (const specifier of node.specifiers) {
    if (specifier.type === "ImportSpecifier") {
      if (specifier.importKind !== "type")
        names.push(
          specifier.imported.type === "Identifier"
            ? specifier.imported.name
            : specifier.imported.value,
        )
    } else if (specifier.type === "ExportSpecifier") {
      if (specifier.exportKind !== "type")
        names.push(
          specifier.local.type === "Identifier" ? specifier.local.name : specifier.local.value,
        )
    } else return null
  }

  return names
}

function effectSpecifier(specifier: string): boolean {
  return specifier === "effect" || specifier.startsWith("effect/")
}

function semaphoreImportNode(node: ImportNode): ESTree.Node | null {
  if (!node.source || !effectSpecifier(node.source.value) || typeOnly(node)) return null

  const semaphoreModule = /(?:^|\/)Semaphore$/.test(node.source.value)

  if (node.type === "ImportDeclaration") {
    for (const specifier of node.specifiers) {
      if (
        semaphoreModule &&
        (specifier.type === "ImportDefaultSpecifier" ||
          specifier.type === "ImportNamespaceSpecifier")
      )
        return specifier

      if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue

      const name =
        specifier.imported.type === "Identifier"
          ? specifier.imported.name
          : specifier.imported.value

      if (name === "Semaphore") return specifier
    }
  }

  if (node.type === "ExportNamedDeclaration") {
    for (const specifier of node.specifiers) {
      if (specifier.type !== "ExportSpecifier" || specifier.exportKind === "type") continue

      const name =
        specifier.local.type === "Identifier" ? specifier.local.name : specifier.local.value

      if (name === "Semaphore") return specifier
    }
  }

  return null
}

function boundSemaphoreName(call: ESTree.CallExpression): string | null {
  let node: ESTree.Node = call
  const yielded = node.parent

  if (
    yielded &&
    (yielded.type === "YieldExpression" || yielded.type === "AwaitExpression") &&
    yielded.argument === node
  )
    node = yielded

  const owner = node.parent

  if (!owner) return null

  if (owner.type === "VariableDeclarator" && owner.id.type === "Identifier" && owner.init === node)
    return owner.id.name

  if (
    owner.type === "Property" &&
    owner.value === node &&
    !owner.computed &&
    owner.key.type === "Identifier"
  )
    return owner.key.name

  return null
}

function semaphoreCall(path: string | null): boolean {
  return (
    path === "effect.Semaphore.make" ||
    path === "effect.Semaphore.makeUnsafe" ||
    path === "effect/Semaphore.make" ||
    path === "effect/Semaphore.makeUnsafe"
  )
}

function contractImport(node: ESTree.Node, allowed: ReadonlySet<string>): boolean {
  const names = runtimeNames(node)

  return names !== null && names.every((name) => allowed.has(name))
}

function writesToDatabase({ tag, quasi }: ESTree.TaggedTemplateExpression): boolean {
  if (tag.type !== "Identifier" || tag.name !== "sql") return false
  const statement = quasi.quasis.map(({ value }) => value.cooked ?? value.raw).join(" ")

  return /^\s*UPDATE\b|\bUPDATE\s+\w+\s+SET\b|\bINSERT\s+(?:OR\s+\w+\s+)?INTO\b|\bREPLACE\s+INTO\b|\bDELETE\s+FROM\b/i.test(
    statement,
  )
}

function closestLockCall(node: ESTree.Node): "step" | "exclusive" | null {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type !== "CallExpression" || current.callee.type !== "MemberExpression") continue
    const name = propertyName(current.callee)

    if (name === "step" || name === "exclusive") return name
  }

  return null
}

export const architecture = defineRule({
  meta: {
    type: "problem",
    schema: [],
    messages: {
      fixture: "Production code cannot import test fixtures or Gallery code ({{target}}).",
      renderer:
        "Renderer code uses @glass/contracts and its RPC client; do not import backend/main/preload implementations, Electron or Node builtins ({{target}}).",
      contracts:
        "Shared contracts cannot import app implementations or app test fixtures ({{target}}).",
      transport:
        "Keep backend logic independent of HTTP/RPC transport implementation ({{target}}). Use contracts or a service adapter; transport owners are listed in tools/oxlint/glass/architecture.ts.",
      standalone:
        "The verify-glass helper loads the fakes that import this file under plain Node, which can't resolve the server's extensionless imports, so it imports nothing ({{target}}).",
      checkoutGit:
        "Run git {{command}} through apps/server/src/checkoutGit.ts: git fails a worktree change that overlaps a fetch or another worktree change on the same checkout.",
      semaphore:
        "Use a WriteLock from apps/server/src/writeLock.ts instead of a Semaphore ({{target}}): step for writes, exclusive for reads and external work. See Write locks in tools/oxlint/glass/README.md.",
      exclusiveWrite:
        "Write to the database in the save phase of WriteLock.step, not in exclusive, which can be interrupted between the write and what follows it. See Write locks in tools/oxlint/glass/README.md.",
    },
  },
  create(context) {
    const filename = projectPath(context.filename)
    const server = filename.startsWith("apps/server/src/")
    const serverFile = server ? filename.slice("apps/server/src/".length) : ""

    function reportSemaphoreImport(node: ImportNode) {
      if (!server || serverFile === "writeLock.ts" || semaphoreBindings.has(serverFile)) return
      const specifier = semaphoreImportNode(node)

      if (specifier)
        context.report({
          node: specifier,
          messageId: "semaphore",
          data: { target: node.source?.value ?? "effect" },
        })
    }

    const availableBindings = new Set(semaphoreBindings.get(serverFile))

    function reportSemaphoreCall(node: ESTree.CallExpression) {
      if (!server || serverFile === "writeLock.ts") return

      if (!semaphoreCall(importedPath(context.sourceCode, node.callee))) return
      const name = boundSemaphoreName(node)

      if (name !== null && availableBindings.delete(name)) return

      context.report({
        node,
        messageId: "semaphore",
        data: { target: name === null ? "Semaphore.make" : `Semaphore (${name})` },
      })
    }

    function reportCheckoutGit(node: ESTree.ArrayExpression) {
      if (!server || serverFile === "checkoutGit.ts") return
      const command = gitCommand(node)

      if (command !== null && lockedGitCommands.has(command))
        context.report({ node, messageId: "checkoutGit", data: { command } })
    }

    if (isTest(filename)) {
      if (!server) return {}

      return {
        ImportDeclaration: reportSemaphoreImport,
        ExportNamedDeclaration: reportSemaphoreImport,
        CallExpression: reportSemaphoreCall,
      }
    }

    const renderer = filename.startsWith("apps/desktop/src/renderer/")
    const contracts = filename.startsWith("packages/contracts/")
    const desktop = filename.startsWith("apps/desktop/src/")
    const plugin = filename.startsWith("packages/plugin/src/")

    if (!desktop && !contracts && !server && !plugin) return {}

    function check(node: ESTree.Node, specifier: string, onlyTypes = false) {
      const resolved = resolver.resolveFileSync(context.filename, specifier)
      const target = resolved.path ? projectPath(resolved.path) : specifier
      let messageId: "fixture" | "renderer" | "contracts" | "transport" | "standalone" | undefined

      if (
        renderer &&
        (isBuiltin(specifier) ||
          resolved.builtin ||
          specifier === "electron" ||
          target.startsWith("apps/server/") ||
          target.startsWith("apps/desktop/src/main/") ||
          target.startsWith("apps/desktop/src/preload/"))
      )
        messageId = "renderer"

      if (contracts && target.startsWith("apps/")) messageId = "contracts"

      if (isTest(target) || target.startsWith("apps/gallery/")) messageId = "fixture"

      if (filename === "apps/server/src/gitEnv.ts" && !onlyTypes) messageId = "standalone"

      if (server && !transportOwners.has(serverFile)) {
        const localTransport =
          target.startsWith("apps/server/src/") &&
          entryPoints.has(target.slice("apps/server/src/".length))

        const effectModule = target
          .replaceAll("\\", "/")
          .match(/\/effect\/(?:dist|src)\/(.+?)(?:\.js|\.ts)$/)?.[1]

        const rpc = effectModule === "rpc/index" || effectModule?.startsWith("rpc/")
        const http = effectModule?.startsWith("http/") || effectModule?.startsWith("http-api/")

        const platformModule = target.match(
          /\/@effect\/platform-node\/(?:dist|src)\/(.+?)(?:\.js|\.ts)$/,
        )?.[1]

        const names = runtimeNames(node)

        const platformHttp =
          platformModule === "index"
            ? names === null || names.some((name) => /^Node(?:Http|ClusterHttp)/.test(name))
            : platformModule?.startsWith("NodeHttp") ||
              platformModule?.startsWith("NodeClusterHttp")

        const mcp =
          effectModule === "ai/index" &&
          (names === null || names.some((name) => mcpTransport.has(name)))

        const nativeHttp = ["http", "https", "http2"].includes(
          (resolved.builtin?.resolved ?? specifier).replace(/^node:/, ""),
        )

        const rpcContract =
          rpcContracts.has(effectModule?.slice(4) ?? "") || contractImport(node, rpcContracts)

        const httpContract =
          httpContracts.has(effectModule?.slice(5) ?? "") || contractImport(node, httpContracts)

        const outboundClient =
          outboundClients.has(serverFile ?? "") &&
          http &&
          (httpClient.has(effectModule?.slice(5) ?? "") || contractImport(node, httpClient))

        const externalTransport =
          !onlyTypes &&
          ((rpc && !rpcContract) ||
            (http && !httpContract && !outboundClient) ||
            platformHttp ||
            mcp ||
            nativeHttp)

        if (localTransport || externalTransport) messageId = "transport"
      }

      if (messageId) context.report({ node, messageId, data: { target } })
    }

    function declaration(node: ImportNode) {
      if (node.source) check(node, node.source.value, typeOnly(node))
    }

    return {
      ArrayExpression: reportCheckoutGit,
      TaggedTemplateExpression(node) {
        if (server && writesToDatabase(node) && closestLockCall(node) === "exclusive")
          context.report({ node, messageId: "exclusiveWrite" })
      },
      ImportDeclaration(node) {
        declaration(node)
        reportSemaphoreImport(node)
      },
      ExportNamedDeclaration(node) {
        declaration(node)
        reportSemaphoreImport(node)
      },
      ExportAllDeclaration: declaration,
      ImportExpression(node) {
        const specifier = literalString(node.source)

        if (specifier) check(node, specifier)
      },
      TSImportType(node) {
        check(node, node.source.value, true)
      },
      TSImportEqualsDeclaration(node) {
        if (node.moduleReference.type === "TSExternalModuleReference")
          check(node, node.moduleReference.expression.value, node.importKind === "type")
      },
      CallExpression(node) {
        reportSemaphoreCall(node)

        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "require" &&
          importedPath(context.sourceCode, node.callee) === "global.require"
        ) {
          const specifier = node.arguments[0] && literalString(node.arguments[0])

          if (specifier) check(node, specifier)
        }
      },
    }
  },
})
