// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react"
import { Draft, LinePlace } from "@glass/contracts"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, it } from "vite-plus/test"
import { LineDraft } from "./Drafts"
import { DraftStore } from "./useDrafts"
import { seedGreeting } from "../../test/pullRequests"
import { callBackend, fakePullRequest, loadWorkspace, testRegistry } from "../../test/testBackend"
import { hunks, workspace } from "../../test/workspace"

const draftStore = async (
  drafts: ReadonlyArray<{ readonly line: number; readonly body: string }>,
  summary?: string,
) => {
  const registry = testRegistry({
    seed: seedGreeting({
      pendingReview: {
        drafts: drafts.map((draft) => ({
          ...draft,
          path: "greet.ts",
          side: "RIGHT",
          diffHunk: hunks,
        })),
      },
    }),
  })

  const loaded = await loadWorkspace(registry)
  const pullRequest = await callBackend(registry, () => fakePullRequest())

  return {
    registry,
    store: new DraftStore(loaded, registry, () => {}, summary),
    ids: loaded.drafts.map(({ id }) => id),
    pullRequest,
  }
}

it("keeps a nonempty Draft on Cancel or Escape and deletes only after confirmation", async () => {
  const {
    registry,
    store,
    pullRequest,
    ids: [id],
  } = await draftStore([{ line: 2, body: "Keep this feedback" }])

  const onGitHub = () => pullRequest.pendingReview?.drafts.map((draft) => draft.id) ?? []

  render(
    <RegistryContext.Provider value={registry}>
      <LineDraft store={store} draftKey={id!} onReload={() => {}} onAsk={() => {}} />
    </RegistryContext.Provider>,
  )
  const user = userEvent.setup()

  const editor = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Draft on greet.ts line +2",
  })

  await user.click(editor)
  await user.keyboard("{Escape}")
  const dialog = await screen.findByRole("alertdialog", { name: "Delete this Draft?" })
  const cancel = within(dialog).getByRole("button", { name: "Cancel" })
  await waitFor(() => expect(document.activeElement).toBe(cancel))
  expect(onGitHub()).toEqual([id])
  await user.click(cancel)
  await waitFor(() => expect(document.activeElement).toBe(editor))
  expect(editor.value).toBe("Keep this feedback")

  await user.keyboard("{Escape}")
  await screen.findByRole("alertdialog")
  await user.keyboard("{Escape}")
  await waitFor(() => expect(document.activeElement).toBe(editor))
  expect(onGitHub()).toEqual([id])

  await user.keyboard("{Escape}")
  await user.click(await screen.findByRole("button", { name: "Delete Draft" }))
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull())
  expect(onGitHub()).toEqual([])
})

it("offers a new Draft to the agent, but keeps a saved Draft a Draft", async () => {
  const registry = testRegistry()

  const store = new DraftStore(
    workspace([
      new Draft({
        id: "D1",
        path: "greet.ts",
        place: LinePlace.make({ side: "new", line: 3 }),
        body: "Hi",
      }),
    ]),
    registry,
    () => {},
  )

  let asks = 0
  store.start("greet.ts", "new", 2)
  const key = store.views().find((draft) => draft.key !== "D1")!.key
  render(
    <RegistryContext.Provider value={registry}>
      <LineDraft store={store} draftKey="D1" onReload={() => {}} onAsk={() => {}} />
      <LineDraft
        store={store}
        draftKey={key}
        onReload={() => {}}
        onAsk={() => {
          asks += 1
        }}
      />
    </RegistryContext.Provider>,
  )
  const user = userEvent.setup()

  const ask = screen.getByRole("button", { name: "Ask the agent about greet.ts line +2" })
  expect(ask).toHaveProperty("disabled", true)
  await user.keyboard("Who calls this?")
  expect(ask).toHaveProperty("disabled", false)
  expect(screen.queryByRole("button", { name: "Ask the agent about greet.ts line +3" })).toBeNull()

  await user.keyboard("{Meta>}{Enter}{/Meta}")
  expect(asks).toBe(1)
})

it("offers Comment only while it's the only Draft, publishing it without the Review summary and holding the card until Reload", async () => {
  let reloads = 0

  const {
    registry,
    store,
    pullRequest,
    ids: [id, other],
  } = await draftStore(
    [
      { line: 2, body: "Hi" },
      { line: 3, body: "Hi" },
    ],
    "Later",
  )

  render(
    <RegistryContext.Provider value={registry}>
      <LineDraft store={store} draftKey={id!} onReload={() => (reloads += 1)} onAsk={() => {}} />
    </RegistryContext.Provider>,
  )
  const comment = { name: "Comment with Draft on greet.ts line +2" }
  expect(screen.queryByRole("button", comment)).toBeNull()

  store.remove(other!)
  await userEvent.setup().click(await screen.findByRole("button", comment))
  await waitFor(() => expect(reloads).toBe(1))
  expect(pullRequest.reviews).toMatchObject([{ state: "COMMENTED", bodyHtml: "" }])
  expect(pullRequest.reviewThreads.map(({ line }) => line)).toEqual([2])
  expect(store.summary()).toBe("Later")
  expect(screen.getByRole("textbox")).toHaveProperty("readOnly", true)
  expect(screen.getByRole("button", comment)).toHaveProperty("disabled", true)
  expect(screen.queryByText("Saved privately")).toBeNull()
})

it("saves on Enter, adds a line on Option+Enter, and comments on Shift+Enter", async () => {
  let reloads = 0

  const {
    registry,
    store,
    pullRequest,
    ids: [id],
  } = await draftStore([{ line: 2, body: "Hi" }])

  render(
    <RegistryContext.Provider value={registry}>
      <LineDraft store={store} draftKey={id!} onReload={() => (reloads += 1)} onAsk={() => {}} />
    </RegistryContext.Provider>,
  )
  const user = userEvent.setup()

  await user.type(screen.getByRole("textbox"), "!{Alt>}{Enter}{/Alt}more")
  screen.getByText("Not saved")
  expect(pullRequest.pendingReview?.drafts.map(({ body }) => body)).toEqual(["Hi"])

  await user.keyboard("{Enter}")
  await screen.findByText("Saved privately")
  expect(pullRequest.pendingReview?.drafts.map(({ body }) => body)).toEqual(["Hi!\nmore"])

  await user.keyboard("{Shift>}{Enter}{/Shift}")
  await waitFor(() => expect(reloads).toBe(1))
  expect(pullRequest.reviews).toMatchObject([{ state: "COMMENTED" }])
})
