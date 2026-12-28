# deepsec

The [deepsec](https://www.npmjs.com/package/deepsec) security scanner's workspace for Glass.
`data/glass/INFO.md` is the context deepsec gives the model with every batch: Glass's auth shape,
threat model, and known false positives. Keep it under 100 lines and update it when one of those
changes. Scan output is gitignored.

## Running a scan

From this folder, after `pnpm install`:

```bash
pnpm deepsec scan                                    # regex candidates, free
pnpm deepsec process --files-from <list> --concurrency 8
pnpm deepsec export --format md-dir --out ./findings
```

`process` is the AI stage, and it runs Opus 5.6 at high thinking (`deepsec.config.ts`) on your
`claude` login. It has no cost cap, so the list is what bounds it: one path per line, from the repo
root. It exits 1 when it finds anything.

For a full scan, list:

- The candidates in `apps/server/src` and `apps/desktop/src/main`, except those with only
  `insecure-crypto` or `missing-await` hits. Those are almost all noise here: `DESC` in SQL and
  `yield*` in `Effect.gen`.
- Security-relevant files that leaves out, such as `processes.ts`, `prompt.ts`, both ends of the
  Sandbox tunnel, the Lead and Notes tools, and the preload.

In December 2026 that was 113 files, 48 findings and about $39 at list prices. To re-check only what
changed, pass `--diff <ref>` instead of a list.

The repo is public, so keep findings out of it until they're fixed.
