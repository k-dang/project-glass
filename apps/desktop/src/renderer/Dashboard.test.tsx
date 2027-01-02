// @vitest-environment happy-dom
import { PullRequestRef } from "@glass/contracts"
import { cleanup, screen, within } from "@testing-library/react"
import { Effect } from "effect"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { FakeGitHub, type TestBackend } from "../../test/testBackend"
import { base } from "../../test/pullRequests"
import { mountApp } from "../../test/app"

const mount = (backend: TestBackend) => mountApp(backend, "/")

afterEach(async () => {
  cleanup()
  await vi.dynamicImportSettled()
  window.history.replaceState(null, "", "#/")
})

it("lists the Review queue and the open To-dos", async () => {
  mount({
    seed: Effect.map(FakeGitHub, (github) => {
      github.seedPullRequest({
        owner: "octo-org",
        repo: "glass",
        number: 42,
        title: "Greet the world",
        base: base("b0"),
        head: base("h42"),
      })
      github.seedPullRequest({
        owner: "octo-org",
        repo: "glass",
        number: 7,
        title: "Wave",
        base: base("b0"),
        head: base("h7"),
      })
    }),
    setup: (client) =>
      Effect.gen(function* () {
        yield* client.AddToReviewQueue({
          references: [42, 7].map(
            (number) => new PullRequestRef({ owner: "octo-org", repo: "glass", number }),
          ),
        })

        for (const title of ["Reply to Mona", "Ship the flag", "Rebase the branch"])
          yield* client.AddToDo({ title, notes: "", images: [] })

        yield* client.SetToDoDone({ id: 2, done: true })
      }),
  })

  const queue = await screen.findByRole("list", { name: "Review queue" })
  expect(
    within(queue)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")),
  ).toEqual(["/#/reviews/octo-org/glass/42", "/#/reviews/octo-org/glass/7"])

  const toDos = await screen.findByRole("list", { name: "Open to-dos" })
  const dashboard = screen.getByRole("main", { name: "Dashboard" })
  const browse = await within(dashboard).findByRole("link", { name: "Browse pull requests" })
  expect(browse.getAttribute("href")).toBe("/#/reviews?list=needs-review")
  expect(
    within(dashboard)
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent),
  ).toEqual(["Continue where you left off", "Review queue", "To-dos", "Activity"])
  expect(
    within(toDos)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Rebase the branch", "Reply to Mona"])
})
