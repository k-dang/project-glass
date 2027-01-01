import { Effect, Exit } from "effect"
import { expect, it, vi } from "vite-plus/test"
import { eventually } from "../../test/eventually"
import { seedGreeting } from "../../test/pullRequests"
import {
  type Handlers,
  type HeldCall,
  hold,
  loadWorkspace,
  next,
  park,
  type Parked,
  testRegistry,
} from "../../test/testBackend"
import { hunks } from "../../test/workspace"
import { WorkspaceFeedback, type ReloadFeedback } from "./workspaceFeedback"

const seeded = async (handlers: Partial<Handlers> = {}) => {
  const registry = testRegistry({
    seed: Effect.map(
      seedGreeting({
        pendingReview: {
          drafts: [{ path: "greet.ts", line: 2, side: "RIGHT", diffHunk: hunks, body: "Saved" }],
        },
      }),
      (pullRequest) => {
        const { id } = pullRequest.addReviewThread({
          path: "greet.ts",
          line: 2,
          diffHunk: hunks,
          comments: [{ author: "hubot", bodyHtml: "Why?" }],
        })

        pullRequest.push({ outdatedReviewThreads: [id] })
      },
    ),
    handlers,
  })

  const workspace = await loadWorkspace(registry)

  return {
    registry,
    workspace,
    draft: workspace.drafts[0]!.id,
    reviewThread: workspace.outdatedReviewThreads[0]!.id,
  }
}

it("drains pending and newer Draft saves and other writes before replacing, carrying current unsent feedback", async () => {
  const updates: Array<HeldCall<"UpdateDraft">> = []
  const viewed: Array<HeldCall<"SetFileViewed">> = []
  const resolves: Array<HeldCall<"SetReviewThreadResolved">> = []

  const replacements: Array<Parked<ReloadFeedback, void>> = []

  const confirm = vi.fn<(lost: ReadonlyArray<string>) => Effect.Effect<boolean>>(() =>
    Effect.succeed(true),
  )

  const { registry, workspace, draft, reviewThread } = await seeded({
    UpdateDraft: hold(updates),
    SetFileViewed: hold(viewed),
    SetReviewThreadResolved: hold(resolves),
  })

  const feedback = new WorkspaceFeedback(workspace, registry, () => {})

  feedback.drafts.edit(draft, "First save")
  feedback.drafts.save(draft)
  const first = await next(updates)

  feedback.drafts.edit(draft, "Latest text")
  feedback.drafts.setSummary("Looks")
  feedback.replies.edit(reviewThread, "Keep this Reply")
  feedback.replies.edit("gone", "Review thread removed by GitHub")
  feedback.viewedFiles.set("greet.ts", true)
  feedback.resolutions.set(reviewThread, true)
  const viewing = await next(viewed)
  const resolving = await next(resolves)
  const reloading = Effect.runPromise(feedback.prepareReload(confirm, park(replacements)))

  first.proceed()
  const latest = await next(updates)

  expect(latest.payload.body).toBe("Latest text")
  latest.proceed()
  viewing.proceed()
  await eventually(() => expect(feedback.viewedFiles.snapshot().saving.size).toBe(0))
  expect(replacements).toHaveLength(0)
  expect(confirm).not.toHaveBeenCalled()

  resolving.proceed()
  const replacement = await next(replacements)

  feedback.drafts.setSummary("Looks close")

  const nextFeedback = new WorkspaceFeedback(workspace, registry, () => {}, replacement.payload)

  expect(nextFeedback.drafts.summary()).toBe("Looks close")
  expect(nextFeedback.replies.view(reviewThread).body).toBe("Keep this Reply")
  expect(nextFeedback.replies.view("gone").body).toBe("")
  expect(confirm).toHaveBeenCalledExactlyOnceWith([])
  feedback.dispose()
  replacement.answer(Effect.void)
  await reloading
  nextFeedback.dispose()
})

it("releases a cancelled Reload without releasing the overlapping leave hold", async () => {
  const viewed: Array<HeldCall<"SetFileViewed">> = []

  const choices: Array<Parked<ReadonlyArray<string>, boolean>> = []
  const replace = vi.fn<() => Effect.Effect<void>>(() => Effect.void)
  const cancellation = new AbortController()
  const { registry, workspace, draft, reviewThread } = await seeded({ SetFileViewed: hold(viewed) })

  const feedback = new WorkspaceFeedback(workspace, registry, () => {})

  feedback.replies.edit(reviewThread, "Unsent")
  feedback.viewedFiles.set("greet.ts", true)
  const viewing = await next(viewed)

  const reloading = Effect.runPromiseExit(
    feedback.prepareReload(() => Effect.succeed(true), replace),
    { signal: cancellation.signal },
  )

  const leaving = Effect.runPromise(feedback.prepareLeave(park(choices)))
  const choice = await next(choices)

  cancellation.abort()
  expect(Exit.isFailure(await reloading)).toBe(true)
  feedback.drafts.edit(draft, "Ignored")
  feedback.replies.edit(reviewThread, "Ignored")
  expect(feedback.drafts.view(draft)?.body).toBe("Saved")
  expect(feedback.replies.view(reviewThread).body).toBe("Unsent")
  expect(feedback.viewedFiles.snapshot().locked).toBe(false)
  expect(registry.get(feedback.resolutions.lockedAtom)).toBe(false)

  choice.answer(Effect.succeed(false))
  expect(await leaving).toBe(false)
  feedback.drafts.edit(draft, "Editable")
  feedback.replies.edit(reviewThread, "Editable")
  expect(feedback.drafts.view(draft)?.body).toBe("Editable")
  expect(feedback.replies.view(reviewThread).body).toBe("Editable")
  viewing.proceed()
  await eventually(() => expect(feedback.viewedFiles.snapshot().saving.size).toBe(0))
  expect(replace).not.toHaveBeenCalled()
  feedback.dispose()
})

it("holds Drafts and Replies at once, saving an unsaved Draft before asking to leave", async () => {
  const updates: Array<HeldCall<"UpdateDraft">> = []
  const choices: Array<Parked<ReadonlyArray<string>, boolean>> = []

  const { registry, workspace, draft, reviewThread } = await seeded({ UpdateDraft: hold(updates) })

  const feedback = new WorkspaceFeedback(workspace, registry, () => {})

  feedback.drafts.edit(draft, "Unsaved")
  const leaving = Effect.runPromise(feedback.prepareLeave(park(choices)))

  feedback.drafts.edit(draft, "Too late")
  feedback.replies.edit(reviewThread, "Too late")

  const update = await next(updates)

  expect(update.payload.body).toBe("Unsaved")
  expect(choices).toHaveLength(0)
  update.proceed()

  const choice = await next(choices)

  expect(choice.payload).toEqual([])
  choice.answer(Effect.succeed(false))
  expect(await leaving).toBe(false)
  expect(feedback.drafts.view(draft)?.body).toBe("Unsaved")
  expect(feedback.replies.view(reviewThread).body).toBe("")
  expect(updates).toHaveLength(0)
  feedback.dispose()
})

it("releases holds when confirmation defects or is interrupted", async () => {
  const { registry, workspace, draft, reviewThread } = await seeded()

  const feedback = new WorkspaceFeedback(workspace, registry, () => {})

  const failure = await Effect.runPromiseExit(
    feedback.prepareLeave(() => Effect.die("Prompt failed")),
  )

  expect(Exit.isFailure(failure)).toBe(true)
  const choices: Array<Parked<ReadonlyArray<string>, boolean>> = []
  const cancellation = new AbortController()

  const leaving = Effect.runPromiseExit(feedback.prepareLeave(park(choices)), {
    signal: cancellation.signal,
  })

  await next(choices)
  cancellation.abort()
  expect(Exit.isFailure(await leaving)).toBe(true)
  feedback.drafts.edit(draft, "Editable")
  feedback.replies.edit(reviewThread, "Editable")
  expect(feedback.drafts.view(draft)?.body).toBe("Editable")
  expect(feedback.replies.view(reviewThread).body).toBe("Editable")
  feedback.dispose()
})

it("disposes its stores, cancelling an Ask and releasing workspace atoms", async () => {
  const asks: Array<HeldCall<"Ask">> = []
  const interrupted = vi.fn<() => void>()

  const { registry, workspace } = await seeded({
    Ask: (payload, options) =>
      hold(asks)(payload, options).pipe(Effect.onInterrupt(() => Effect.sync(interrupted))),
  })

  const baseline = registry.getNodes().size
  const askAnswersKeptPerRevision = 1
  const feedback = new WorkspaceFeedback(workspace, registry, () => {})

  feedback.asks.ask({ path: "greet.ts", side: "new", line: 2 }, "Why?")
  await next(asks)
  feedback.dispose()
  await eventually(() => expect(interrupted).toHaveBeenCalledOnce())
  await eventually(() =>
    expect(registry.getNodes().size).toBe(baseline + askAnswersKeptPerRevision),
  )
})
