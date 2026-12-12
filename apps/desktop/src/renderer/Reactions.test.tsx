// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react"
import { GitHubUnavailable, ReactionGroup } from "@glass/contracts"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createAgent } from "@ui-sdk/react/agent"
import { Effect } from "effect"
import { expect, it } from "vite-plus/test"
import { ReactionsRow } from "./Reactions"
import { createReactions } from "./workspaceFeedback"
import {
  callBackend,
  FakeGitHub,
  fakePullRequest,
  type HeldCall,
  hold,
  next,
  testRegistry,
} from "../../test/testBackend"
import { pullRequestRef } from "../../test/workspace"
import { base } from "../../test/pullRequests"

const renderReactions = async () => {
  const calls: Array<HeldCall<"SetReaction">> = []

  const registry = testRegistry({
    seed: Effect.map(FakeGitHub, (github) => {
      const pullRequest = github.seedPullRequest({
        number: pullRequestRef.number,
        base: base("b0"),
        head: base("h1"),
      })

      const { id } = pullRequest.addComment({ author: "hubot", bodyHtml: "<p>Hello</p>" })
      pullRequest.react(id, "THUMBS_UP", "hubot")
    }),
    handlers: { SetReaction: hold(calls) },
  })

  const subjectId = await callBackend(registry, () =>
    Effect.map(fakePullRequest(), ({ comments }) => comments[0]!.id),
  )

  render(
    <RegistryContext.Provider value={registry}>
      <ReactionsRow
        store={createReactions(registry)}
        subjectId={subjectId}
        reactions={[new ReactionGroup({ reaction: "thumbs-up", count: 1, reacted: false })]}
        subjectName="hubot's comment"
      />
    </RegistryContext.Provider>,
  )

  return { calls, subjectId }
}

it("adds to a Reaction someone gave, and shows GitHub's count once it confirms", async () => {
  const { calls, subjectId } = await renderReactions()
  const user = userEvent.setup()

  await user.click(screen.getByRole("button", { name: "thumbs up: 1" }))
  const call = await next(calls)

  expect(call.payload).toEqual({ subjectId, reaction: "thumbs-up", reacted: true })
  expect(screen.getByRole("button", { name: "thumbs up: 1" })).toHaveProperty("disabled", true)
  call.proceed()

  expect(await screen.findByRole("button", { name: "thumbs up: 2, including you" })).toBeTruthy()
})

it("picks a new Reaction, and retries one GitHub refused", async () => {
  const { calls, subjectId } = await renderReactions()
  const user = userEvent.setup()

  await user.click(screen.getByRole("button", { name: "React to hubot's comment" }))
  await user.click(await screen.findByRole("button", { name: "rocket" }))
  const failed = await next(calls)

  expect(failed.payload).toEqual({ subjectId, reaction: "rocket", reacted: true })
  failed.answer(Effect.fail(new GitHubUnavailable({ message: "Offline" })))

  await screen.findByText(/Couldn't add your rocket/)
  await user.click(screen.getByRole("button", { name: "Retry" }))
  const retry = await next(calls)

  expect(retry.payload).toEqual(failed.payload)
  retry.proceed()

  expect(await screen.findByRole("button", { name: "rocket: 1, including you" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "thumbs up: 1" })).toBeTruthy()
  expect(screen.queryByText(/Couldn't add your rocket/)).toBeNull()
})

it("lets an agent find the Reaction picker and pick a Reaction inside it by name", async () => {
  const { calls, subjectId } = await renderReactions()
  const agent = createAgent()

  const picker = agent
    .snapshot()
    .find((entry) => entry.component === "popover" && entry.label === "React to hubot's comment")

  expect(picker).toMatchObject({ open: false })

  const result = await agent.act({
    steps: [{ ref: picker!.ref, action: "press", args: ["rocket"] }],
  })

  expect(result.error).toBeUndefined()
  expect((await next(calls)).payload).toEqual({ subjectId, reaction: "rocket", reacted: true })
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})
