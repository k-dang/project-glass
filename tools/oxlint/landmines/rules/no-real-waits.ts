import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { allowlistSchema, reportAllowed } from "../lib/allowlist.ts";

const testFile = /\.test\.[cm]?[jt]sx?$|\/(?:test|e2e)\//;
const effectWaits = new Set(["sleep", "delay"]);
const timers = new Set(["setTimeout", "setInterval"]);
const timerOwners = new Set(["window", "globalThis", "global"]);
const promiseTimers = new Set(["timers/promises", "node:timers/promises"]);

function memberCall(callee: ESTree.Node) {
  if (
    callee.type !== "MemberExpression" ||
    callee.computed ||
    callee.object.type !== "Identifier" ||
    callee.property.type !== "Identifier"
  ) {
    return null;
  }

  return { owner: callee.object.name, name: callee.property.name };
}

function effectWait(node: ESTree.CallExpression) {
  const member = memberCall(node.callee);

  return member !== null && member.owner === "Effect" && effectWaits.has(member.name);
}

function timerName(callee: ESTree.Node) {
  if (callee.type === "Identifier") {
    return timers.has(callee.name) ? callee.name : null;
  }

  const member = memberCall(callee);

  return member !== null && timerOwners.has(member.owner) && timers.has(member.name)
    ? member.name
    : null;
}

function realTimer(node: ESTree.CallExpression) {
  if (timerName(node.callee) === null) {
    return false;
  }

  const delay = node.arguments[1];

  return delay !== undefined && !(delay.type === "Literal" && delay.value === 0);
}

export const noRealWaits = defineRule({
  meta: {
    type: "problem",
    schema: allowlistSchema,
    docs: {
      description:
        "Tests wait on events and test-controlled time, never on real time passing.",
    },
    messages: {
      wait: "Do not wait on real time in tests. Drive time with TestClock, or hold the work on a gate (a Latch or Deferred) the test opens once it has seen what it waits for.",
      stale:
        "This file now has {{count}} real waits; lower its no-real-waits allowlist entry for {{path}} to {{count}}, or remove the entry at 0.",
    },
  },
  create(context) {
    if (!testFile.test(context.physicalFilename.replaceAll("\\", "/"))) {
      return {};
    }

    const waits: ESTree.Node[] = [];

    return {
      ImportDeclaration(node) {
        if (promiseTimers.has(node.source.value)) {
          waits.push(node);
        }
      },
      CallExpression(node) {
        if (effectWait(node) || realTimer(node)) {
          waits.push(node);
        }
      },
      "Program:exit"(program) {
        reportAllowed(context, program, waits, "wait");
      },
    };
  },
});
