// How CI's --shard splits the database suite (both stacks, vitest.db.config.mts):
// by recorded duration, not vitest's hash of the path. Longest file first,
// each into the shard that is lightest so far. Every shard works out the same
// split from the same list of files, so each file runs in exactly one.
// Only the split is ours: the order within a shard stays vitest's.
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { DEFAULT_WEIGHT, SHARD_WEIGHTS } from "./shard-weights";

/** The path from the app, forward slashes, lower case: the same on any machine. */
export function shardKey(root: string, path: string): string {
  const clean = (p: string) => p.replaceAll("\\", "/").toLowerCase();
  const base = `${clean(root).replace(/\/$/, "")}/`;
  const file = clean(path);
  return file.startsWith(base) ? file.slice(base.length) : file;
}

export function splitByDuration<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  count: number,
  weights: Readonly<Record<string, number>> = SHARD_WEIGHTS,
): T[][] {
  const weighed = items
    .map((item) => {
      const key = keyOf(item);
      return { item, key, weight: weights[key] ?? DEFAULT_WEIGHT };
    })
    .sort(
      (a, b) =>
        b.weight - a.weight || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
  const shards = Array.from({ length: count }, () => ({
    total: 0,
    items: [] as T[],
  }));
  for (const { item, weight } of weighed) {
    // The first of the lightest, so equal totals always fall the same way.
    const lightest = shards.reduce((a, b) => (b.total < a.total ? b : a));
    lightest.total += weight;
    lightest.items.push(item);
  }
  return shards.map((shard) => shard.items);
}

export class DurationSequencer extends BaseSequencer {
  override async shard(
    files: TestSpecification[],
  ): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    const { index, count } = shard!;
    return splitByDuration(
      files,
      (spec) => shardKey(root, spec.moduleId),
      count,
    )[index - 1]!;
  }
}
