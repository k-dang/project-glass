import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { allowlistSchema, reportAllowed } from "../lib/allowlist.ts";

const testFile = /\.test\.[cm]?[jt]sx?$|\/(?:test|e2e)\//;

const banned = new Map([
  ["Stream", "runHead"],
  ["Option", "getOrThrow"],
]);

export const noUnboundedWaits = defineRule({
  meta: {
    type: "problem",
    schema: allowlistSchema,
    docs: {
      description:
        "Tests wait through until, which fails after a time limit naming what it waited for and the last value it saw.",
    },
    messages: {
      wait: "Wait with until from apps/server/test/until.ts instead of Stream.runHead or Option.getOrThrow. until fails within its time limit, naming what it waited for and the last value it saw; these hang, or fail without saying what was missing.",
      stale:
        "This file now has {{count}} unbounded waits; lower its no-unbounded-waits allowlist entry for {{path}} to {{count}}, or remove the entry at 0.",
    },
  },
  create(context) {
    if (!testFile.test(context.physicalFilename.replaceAll("\\", "/"))) {
      return {};
    }

    const waits: ESTree.Node[] = [];

    return {
      MemberExpression(node) {
        if (
          !node.computed &&
          node.object.type === "Identifier" &&
          node.property.type === "Identifier" &&
          banned.get(node.object.name) === node.property.name
        ) {
          waits.push(node);
        }
      },
      "Program:exit"(program) {
        reportAllowed(context, program, waits, "wait");
      },
    };
  },
});
