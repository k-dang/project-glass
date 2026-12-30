import { expect, it } from "vite-plus/test"
import { summarizeHeap } from "../../../.agents/skills/profile-glass/scripts/heap.ts"

const MiB = 1024 * 1024

const snapshot = {
  snapshot: {
    meta: {
      node_fields: ["type", "name", "id", "self_size", "edge_count"],
      node_types: [["object", "string", "synthetic"], "string", "number", "number", "number"],
      edge_fields: ["type", "name_or_index", "to_node"],
      edge_types: [["property", "element", "weak"], "string_or_number", "node"],
    },
    node_count: 6,
    edge_count: 7,
  },
  nodes: [
    [2, 0, 1, 0, 3],
    [0, 1, 2, MiB, 2],
    [0, 2, 3, MiB, 1],
    [1, 3, 4, 4 * MiB, 0],
    [0, 4, 5, 2 * MiB, 1],
    [0, 5, 6, 8 * MiB, 0],
  ].flat(),
  edges: [
    [0, 6, 5],
    [0, 7, 10],
    [2, 8, 25],
    [0, 8, 15],
    [0, 9, 20],
    [0, 8, 15],
    [1, 0, 5],
  ].flat(),
  strings: [
    "",
    "Store",
    '<div title="private title">',
    "ghp_secret",
    "Entry",
    "Collected",
    "store",
    "view",
    "shared",
    "octo-org/private repo ghp_secret",
  ],
}

const summary = summarizeHeap(Buffer.from(JSON.stringify(snapshot)))

it("charges an object only for what it alone keeps alive", () => {
  expect(summary).toContain("heap: 8.0 MiB in 5 reachable objects")
  expect(summary).toMatch(/3\.0 MiB\s+1\.0 MiB\s+1\s+Store/)
  expect(summary).toMatch(/1\.0 MiB\s+1\.0 MiB\s+1\s+<div>/)
  expect(summary).toContain("4.0 MiB (50%)  (string)")
  expect(summary).not.toContain("Collected")
})

it("never prints strings, keys that aren't code names, or element attributes", () => {
  expect(summary).toContain("  2.0 MiB (25%)  [key]: Entry")
  expect(summary).not.toContain("ghp_secret")
  expect(summary).not.toContain("private title")
})
