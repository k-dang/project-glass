import { statSync } from "node:fs"
import { BaseSequencer, type TestSpecification } from "vite-plus/test/node"

export const splitBySize = <A extends { readonly path: string; readonly size: number }>(
  files: ReadonlyArray<A>,
  count: number,
): ReadonlyArray<ReadonlyArray<A>> => {
  const startUp = files.reduce((total, file) => total + file.size, 0) / files.length / 2
  const shards = Array.from({ length: count }, () => ({ files: new Array<A>(), weight: 0 }))

  for (const file of files.toSorted((a, b) => b.size - a.size || (a.path < b.path ? -1 : 1))) {
    const lightest = shards.reduce((least, shard) => (shard.weight < least.weight ? shard : least))
    lightest.files.push(file)
    lightest.weight += file.size + startUp
  }

  return shards.map((shard) => shard.files)
}

export class BalancedSequencer extends BaseSequencer {
  override async shard(specs: Array<TestSpecification>) {
    const { shard } = this.ctx.config

    if (shard === undefined) return specs

    const files = specs.map((spec) => ({
      spec,
      path: spec.moduleId,
      size: statSync(spec.moduleId).size,
    }))

    return (splitBySize(files, shard.count)[shard.index - 1] ?? []).map(({ spec }) => spec)
  }
}
