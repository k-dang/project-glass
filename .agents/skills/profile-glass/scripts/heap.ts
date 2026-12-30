import { Schema } from "effect"
import type { Cdp } from "../../verify-glass/scripts/cdp.ts"
import { mib, percent, table } from "./table.ts"

const Chunk = Schema.Struct({ chunk: Schema.String })

const TypeNames = Schema.TupleWithRest(Schema.Tuple([Schema.Array(Schema.String)]), [Schema.Json])

const Header = Schema.fromJsonString(
  Schema.Struct({
    meta: Schema.Struct({
      node_fields: Schema.Array(Schema.String),
      node_types: TypeNames,
      edge_fields: Schema.Array(Schema.String),
      edge_types: TypeNames,
    }),
    node_count: Schema.Int,
    edge_count: Schema.Int,
  }),
)

const Strings = Schema.fromJsonString(Schema.Array(Schema.String))

const SNAPSHOT_TIMEOUT_MS = 5 * 60_000

export const takeHeapSnapshot = async (page: Cdp) => {
  const chunks: Array<Buffer> = []
  const decode = Schema.decodeUnknownSync(Chunk)

  const stop = page.on("HeapProfiler.addHeapSnapshotChunk", (params) => {
    chunks.push(Buffer.from(decode(params).chunk))
  })

  try {
    await page.send(
      "HeapProfiler.takeHeapSnapshot",
      Schema.Struct({}),
      { reportProgress: false },
      undefined,
      SNAPSHOT_TIMEOUT_MS,
    )
  } finally {
    stop()
  }

  return Buffer.concat(chunks)
}

const CODE_NAME = /^[\w$]{1,30}$/

interface Heap {
  readonly nodeCount: number
  readonly typeOf: (node: number) => string
  readonly nameOf: (node: number) => string
  readonly selfSize: (node: number) => number
  readonly firstEdge: Uint32Array
  readonly edgeTo: Uint32Array
  readonly isWeak: (edge: number) => boolean
  readonly edgeName: (edge: number) => string
}

const at = (values: ArrayLike<number>, index: number) => values[index] ?? 0

const field = (fields: ReadonlyArray<string>, name: string) => {
  const index = fields.indexOf(name)

  if (index === -1) throw new Error(`the heap snapshot has no ${name} field`)

  return index
}

const section = (bytes: Buffer, key: string, from: number) => {
  const start = bytes.indexOf(`"${key}":[`, from)

  if (start === -1) throw new Error(`the heap snapshot has no ${key}; it may be incomplete`)

  return start + key.length + 3
}

const readNumbers = (bytes: Buffer, start: number, length: number) => {
  const numbers = new Uint32Array(length)
  let position = start + 1

  for (let index = 0; index < length; index++) {
    let value = 0
    let byte = at(bytes, position++)

    while (byte < 48 || byte > 57) {
      if (byte === 93 || position > bytes.length) throw new Error("the heap snapshot is cut short")
      byte = at(bytes, position++)
    }

    while (byte >= 48 && byte <= 57) {
      value = value * 10 + byte - 48
      byte = at(bytes, position++)
    }

    numbers[index] = value
  }

  return numbers
}

const readHeap = (bytes: Buffer): Heap => {
  const nodesStart = section(bytes, "nodes", 0)

  const header = bytes
    .toString("utf8", bytes.indexOf(":") + 1, nodesStart - '"nodes":'.length)
    .trim()
    .replace(/,$/, "")

  const { meta, node_count: nodeCount, edge_count: edgeCount } = Schema.decodeSync(Header)(header)

  const nodeWidth = meta.node_fields.length
  const edgeWidth = meta.edge_fields.length
  const nodes = readNumbers(bytes, nodesStart, nodeCount * nodeWidth)
  const edgesStart = section(bytes, "edges", nodesStart)
  const edges = readNumbers(bytes, edgesStart, edgeCount * edgeWidth)
  const stringsStart = section(bytes, "strings", edgesStart)

  const strings = Schema.decodeSync(Strings)(
    bytes.toString("utf8", stringsStart, bytes.lastIndexOf("]") + 1),
  )

  const nodeTypes = meta.node_types[0]
  const edgeTypes = meta.edge_types[0]
  const nodeType = field(meta.node_fields, "type")
  const nodeName = field(meta.node_fields, "name")
  const nodeSize = field(meta.node_fields, "self_size")
  const nodeEdges = field(meta.node_fields, "edge_count")
  const edgeType = field(meta.edge_fields, "type")
  const edgeLabel = field(meta.edge_fields, "name_or_index")
  const edgeTarget = field(meta.edge_fields, "to_node")
  const weak = edgeTypes.indexOf("weak")
  const property = edgeTypes.indexOf("property")
  const numbered = new Set(["element", "hidden"].map((type) => edgeTypes.indexOf(type)))
  const firstEdge = new Uint32Array(nodeCount + 1)

  for (let node = 0; node < nodeCount; node++)
    firstEdge[node + 1] = at(firstEdge, node) + at(nodes, node * nodeWidth + nodeEdges)

  const edgeTo = new Uint32Array(edgeCount)

  for (let edge = 0; edge < edgeCount; edge++)
    edgeTo[edge] = at(edges, edge * edgeWidth + edgeTarget) / nodeWidth

  return {
    nodeCount,
    firstEdge,
    edgeTo,
    typeOf: (node) => nodeTypes[at(nodes, node * nodeWidth + nodeType)] ?? "unknown",
    nameOf: (node) => strings[at(nodes, node * nodeWidth + nodeName)] ?? "",
    selfSize: (node) => at(nodes, node * nodeWidth + nodeSize),
    isWeak: (edge) => at(edges, edge * edgeWidth + edgeType) === weak,
    edgeName: (edge) => {
      const label = at(edges, edge * edgeWidth + edgeLabel)
      const type = at(edges, edge * edgeWidth + edgeType)

      if (numbered.has(type)) return `[${label}]`
      const name = strings[label] ?? ""

      return type === property && !CODE_NAME.test(name) ? "[key]" : name
    },
  }
}

const NONE = 0xffffffff

const groupByKey = (
  keys: number,
  eachPair: (add: (key: number, value: number) => void) => void,
) => {
  const first = new Uint32Array(keys + 1)

  eachPair((key) => {
    first[key + 1] = at(first, key + 1) + 1
  })

  for (let key = 0; key < keys; key++) first[key + 1] = at(first, key + 1) + at(first, key)

  const values = new Uint32Array(at(first, keys))
  const next = first.slice()

  eachPair((key, value) => {
    const slot = at(next, key)
    values[slot] = value
    next[key] = slot + 1
  })

  return (key: number) => values.subarray(at(first, key), at(first, key + 1))
}

const retainers = ({ nodeCount, firstEdge, edgeTo, isWeak, selfSize }: Heap) => {
  const order = new Uint32Array(nodeCount)
  const rank = new Uint32Array(nodeCount).fill(NONE)
  const nextEdge = firstEdge.slice()
  const stack = [0]
  let reached = 0
  rank[0] = 0

  for (let node = stack.at(-1); node !== undefined; node = stack.at(-1)) {
    const edge = at(nextEdge, node)

    if (edge === at(firstEdge, node + 1)) {
      stack.pop()
      rank[node] = reached
      order[reached++] = node
      continue
    }

    nextEdge[node] = edge + 1
    const target = at(edgeTo, edge)

    if (rank[target] !== NONE || isWeak(edge)) continue
    rank[target] = 0
    stack.push(target)
  }

  const sources = groupByKey(nodeCount, (add) => {
    for (const source of order.subarray(0, reached)) {
      for (let edge = at(firstEdge, source); edge < at(firstEdge, source + 1); edge++)
        if (!isWeak(edge)) add(at(edgeTo, edge), source)
    }
  })

  const dominator = new Uint32Array(nodeCount).fill(NONE)
  dominator[0] = 0

  for (let changed = true; changed;) {
    changed = false

    for (let index = reached - 2; index >= 0; index--) {
      const node = at(order, index)
      let common = NONE

      for (let source of sources(node)) {
        if (dominator[source] === NONE) continue

        if (common === NONE) {
          common = source
          continue
        }

        while (source !== common) {
          while (at(rank, source) < at(rank, common)) source = at(dominator, source)

          while (at(rank, common) < at(rank, source)) common = at(dominator, common)
        }
      }

      if (dominator[node] !== common) {
        dominator[node] = common
        changed = true
      }
    }
  }

  const retained = new Float64Array(nodeCount)

  for (let index = 0; index < reached; index++) {
    const node = at(order, index)
    retained[node] = at(retained, node) + selfSize(node)

    if (node !== 0) {
      const holder = at(dominator, node)
      retained[holder] = at(retained, holder) + at(retained, node)
    }
  }

  const children = groupByKey(nodeCount, (add) => {
    for (const node of order.subarray(0, reached)) if (node !== 0) add(at(dominator, node), node)
  })

  return { reached, retained, children }
}

type Retainers = ReturnType<typeof retainers>

const NAMED_TYPES = new Set(["object", "native", "closure", "synthetic"])

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}...` : text)

const labelOf = (heap: Heap, node: number) => {
  const type = heap.typeOf(node)

  if (!NAMED_TYPES.has(type)) return `(${type})`
  const name = heap.nameOf(node) || `(${type})`

  return short(name.replace(/^<([\w-]+)[^]*$/, "<$1>"))
}

const LARGEST_GROUPS = 25

const largestGroups = (heap: Heap, { retained, children }: Retainers) => {
  const groups = new Map<string, { count: number; self: number; retained: number; open: number }>()

  const groupOf = (node: number) => {
    const label = labelOf(heap, node)
    const group = groups.get(label) ?? { count: 0, self: 0, retained: 0, open: 0 }
    groups.set(label, group)

    return group
  }

  const stack = [0]

  for (let step = stack.pop(); step !== undefined; step = stack.pop()) {
    if (step < 0) {
      groupOf(~step).open--
      continue
    }

    const group = groupOf(step)
    group.count++
    group.self += heap.selfSize(step)

    if (group.open === 0) group.retained += at(retained, step)
    group.open++
    stack.push(~step)

    for (const child of children(step)) stack.push(child)
  }

  return [...groups]
    .filter(([label]) => label !== labelOf(heap, 0))
    .toSorted(([, a], [, b]) => b.retained - a.retained)
    .slice(0, LARGEST_GROUPS)
    .map(([label, group]) => [mib(group.retained), mib(group.self), String(group.count), label])
}

const HOLDER_LINES = 40

const HOLDER_SHARE = 0.02

const holderLines = (heap: Heap, { retained, children }: Retainers) => {
  const total = at(retained, 0)
  const lines: Array<string> = []

  const heldAs = (holder: number, node: number) => {
    for (let edge = at(heap.firstEdge, holder); edge < at(heap.firstEdge, holder + 1); edge++)
      if (at(heap.edgeTo, edge) === node && !heap.isWeak(edge))
        return `${short(heap.edgeName(edge))}: `

    return ""
  }

  const holderLabel = (node: number) =>
    heap.typeOf(node) === "code" ? `(code) ${heap.nameOf(node).slice(-60)}` : labelOf(heap, node)

  const describe = (node: number, depth: number) => {
    const large = [...children(node)]
      .filter((child) => at(retained, child) >= total * HOLDER_SHARE)
      .toSorted((a, b) => at(retained, b) - at(retained, a))

    for (const child of large) {
      if (lines.length === HOLDER_LINES) return
      const size = at(retained, child)
      lines.push(
        `${"  ".repeat(depth)}${mib(size)} (${percent(size / total)})  ${heldAs(node, child)}${holderLabel(child)}`,
      )
      describe(child, depth + 1)
    }
  }

  describe(0, 0)

  return lines
}

export const summarizeHeap = (snapshot: Buffer) => {
  const heap = readHeap(snapshot)
  const held = retainers(heap)

  return [
    `heap: ${mib(at(held.retained, 0))} in ${held.reached} reachable objects`,
    "",
    ...table(["retained", "self", "count", "constructor"], largestGroups(heap, held), {
      textLast: true,
    }),
    "",
    `What holds it, down to ${percent(HOLDER_SHARE)} of the heap (at most ${HOLDER_LINES} lines):`,
    ...holderLines(heap, held),
  ].join("\n")
}
