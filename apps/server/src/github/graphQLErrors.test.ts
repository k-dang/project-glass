import { assert, it } from "@effect/vitest"
import { isMissingNode } from "./graphQLErrors"

it("counts a node as missing only when GitHub can't find or forbids the whole node", () => {
  const message = "Not available"

  assert.deepStrictEqual(
    [
      { type: "NOT_FOUND", message, path: ["nodes", 0] },
      { type: "FORBIDDEN", message, path: ["nodes", 1] },
      { type: "FORBIDDEN", message, path: ["nodes", 1, "commits"] },
      { type: "NOT_FOUND", message, path: ["repository", "pullRequest"] },
      { type: "NOT_FOUND", message },
      { message, path: ["nodes", 0] },
    ].map(isMissingNode),
    [true, true, false, false, false, false],
  )
})
