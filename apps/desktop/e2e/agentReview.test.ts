import { type AgentReviewAnswer, SUBMIT_REVIEW_TOOL } from "../../server/src/agentHost/reviewTools"
import {
  type FakeModelDelta,
  type FakeModelRequest,
  textOf,
} from "../../server/test/fakeModelProvider"
import { expect, openPullRequest, test } from "./glass"

const base = ["export const retry = () => {", "  return 3", "}"]

const head = [base[0]!, "  return 30", "}"]

const reply = ({ messages }: FakeModelRequest): ReadonlyArray<FakeModelDelta> => {
  const results = messages.filter(({ role }) => role === "tool")

  if (results.length === 0)
    return [{ toolCall: { id: "read", name: "bash", arguments: { command: "cat retry.ts" } } }]

  if (results.length > 1) return [{ text: "Done." }]

  const limit = /return (\d+)/.exec(textOf(results[0]))?.[1] ?? "an unread number of"

  const review: AgentReviewAnswer = {
    markdown: `It now retries ${limit} times.`,
    hotspots: [
      {
        title: `Retries ${limit} times`,
        kind: "public-contract",
        place: { path: "retry.ts", side: "new", startLine: 2, endLine: 2 },
        why: "A caller waits for every attempt.",
        evidence: `return ${limit}`,
        check: "Is that many on purpose?",
      },
    ],
    lowAttention: [],
  }

  return [{ toolCall: { id: "submit", name: SUBMIT_REVIEW_TOOL, arguments: review } }]
}

test.use({ git: true, piModel: { reply } })

test("a real pi reviews a PR from its own checkout, and its review opens on the PR", async ({
  github,
  window,
}) => {
  const pr = github.seedPullRequest({
    base: { sha: "b0", files: { "retry.ts": `${base.join("\n")}\n` } },
    head: { sha: "h1", files: { "retry.ts": `${head.join("\n")}\n` } },
    changedFiles: [
      {
        path: "retry.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "@@ -1,3 +1,3 @@\n export const retry = () => {\n-  return 3\n+  return 30\n }",
      },
    ],
  })

  await openPullRequest(window, pr)
  await window.getByRole("button", { name: "Start Agent review" }).click()

  const card = window.getByRole("region", { name: "Agent review" })
  await expect(card.getByRole("button", { name: /Retries 30 times/ })).toBeVisible()
  await card.getByRole("button", { name: "Read the full review" }).click()
  const messages = window.getByRole("region", { name: "Messages" })
  await expect(messages.getByText("It now retries 30 times.", { exact: true })).toBeVisible()
})
