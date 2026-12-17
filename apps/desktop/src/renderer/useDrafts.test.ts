import {
  type Activity,
  GitHubUnavailable,
  ReviewRejected,
  ReviewSubmitted,
  StaleRevision,
} from "@glass/contracts"
import { Effect } from "effect"
import { afterEach, describe, expect, it } from "vite-plus/test"
import { eventually } from "../../test/eventually"
import { DraftStore } from "./useDrafts"
import { seedGreeting } from "../../test/pullRequests"
import {
  callBackend,
  fakePullRequest,
  type HeldCall,
  hold,
  loadWorkspace,
  next,
  testRegistry,
} from "../../test/testBackend"
import { hunks, recordedPullRequest, revision } from "../../test/workspace"

const hi = { path: "greet.ts", line: 2, side: "RIGHT", diffHunk: hunks, body: "Hi" } as const

const flagged = {
  path: "greet.ts",
  line: 1,
  side: "RIGHT",
  diffHunk: "@@ -1 +1 @@\n-hi\n+hello",
  body: "Was this hi?",
} as const

const stores: Array<DraftStore> = []

afterEach(() => {
  for (const store of stores.splice(0)) store.dispose()
})

const draftStore = async (...drafts: ReadonlyArray<typeof hi | typeof flagged>) => {
  const creates: Array<HeldCall<"CreateDraft">> = []
  const updates: Array<HeldCall<"UpdateDraft">> = []
  const deletes: Array<HeldCall<"DeleteDraft">> = []
  const submits: Array<HeldCall<"SubmitReview">> = []

  const recorded: Array<Activity> = []

  const registry = testRegistry({
    seed: Effect.map(seedGreeting(), (seeded) => {
      for (const draft of drafts) {
        const { id } = seeded.addDraft(draft)

        if (draft === flagged) seeded.push({ outdatedDrafts: [id] })
      }
    }),
    handlers: {
      CreateDraft: hold(creates),
      UpdateDraft: hold(updates),
      DeleteDraft: hold(deletes),
      SubmitReview: hold(submits),
    },
  })

  const workspace = await loadWorkspace(registry)
  const pullRequest = await callBackend(registry, () => fakePullRequest())

  const store = new DraftStore(workspace, registry, (activity) => {
    recorded.push(activity)
  })

  stores.push(store)

  return {
    store,
    workspace,
    ids: workspace.drafts.map(({ id }) => id),
    onGitHub: () => pullRequest.pendingReview?.drafts ?? [],
    creates,
    updates,
    deletes,
    submits,
    recorded,
    made: () => creates.length + updates.length + deletes.length,
  }
}

const save = (store: DraftStore, key: string, body: string) => {
  store.edit(key, body)
  store.save(key)
}

const start = (store: DraftStore) => {
  store.start("greet.ts", "new", 2)

  return store.views()[0]!.key
}

describe("DraftStore", () => {
  it("keeps other Draft cards and line markers stable while editing and saving", async () => {
    const {
      store,
      updates,
      ids: [loaded, other],
    } = await draftStore(hi, flagged)

    const unmount = store.registry.mount(store.viewsAtom)
    const otherView = store.view(other!)
    const places = store.linePlaces()

    save(store, loaded!, "Hi!")
    expect(store.view(other!)).toBe(otherView)
    expect(store.linePlaces()).toBe(places)

    ;(await next(updates)).proceed()
    await eventually(() => expect(store.view(loaded!)?.feedback).toEqual({ type: "draft" }))

    expect(store.view(other!)).toBe(otherView)
    expect(store.linePlaces()).toBe(places)
    unmount()
  })

  // Flaky: Registry disposal timed out at 10s on Windows, then passed on the same seed.
  it.skipIf(process.platform === "win32")(
    "saves only when asked, sending a save asked for mid-call once that call lands",
    async () => {
      const { store, creates, updates, made, onGitHub } = await draftStore()
      const key = start(store)

      store.edit(key, "Why")
      expect(store.view(key)?.feedback).toEqual({ type: "unsaved" })
      expect(made()).toBe(0)

      store.save(key)
      const create = await next(creates)
      store.edit(key, "Why?")

      expect(create.payload).toMatchObject({ path: "greet.ts", side: "new", line: 2, body: "Why" })

      create.proceed()
      await eventually(() => expect(onGitHub()).toHaveLength(1))
      await eventually(() => expect(store.view(key)?.feedback).toEqual({ type: "unsaved" }))
      expect(made()).toBe(0)

      save(store, key, "Why??")
      const update = await next(updates)
      save(store, key, "Why???")
      update.proceed()

      expect((await next(updates)).payload).toEqual({ id: onGitHub()[0]!.id, body: "Why???" })
    },
  )

  it("saves text restored to its last saved version while a save of other text is out", async () => {
    const {
      store,
      updates,
      ids: [loaded],
    } = await draftStore(hi)

    save(store, loaded!, "Hi!")
    const update = await next(updates)
    save(store, loaded!, "Hi")
    update.proceed()

    expect((await next(updates)).payload).toEqual({ id: loaded, body: "Hi" })
  })

  it("deletes a Draft from GitHub when its text is cleared, keeping its card", async () => {
    const {
      store,
      deletes,
      onGitHub,
      ids: [loaded],
    } = await draftStore(hi)

    save(store, loaded!, "  ")
    const deletion = await next(deletes)
    deletion.proceed()

    expect(deletion.payload).toEqual({ id: loaded })
    await eventually(() => expect(store.view(loaded!)?.feedback).toBeNull())
    expect(store.hasUnsaved()).toBe(false)
    expect(onGitHub()).toEqual([])
  })

  it("creates a new Draft from text whose Draft is gone from GitHub", async () => {
    const {
      store,
      creates,
      updates,
      onGitHub,
      ids: [loaded],
    } = await draftStore(hi)

    save(store, loaded!, "Hi!")
    const update = await next(updates)
    onGitHub().splice(0)
    update.proceed()

    expect((await next(creates)).payload).toMatchObject({
      path: "greet.ts",
      side: "new",
      line: 2,
      body: "Hi!",
    })
  })

  it("hands off only a Draft GitHub has never seen, dropping it without a call", async () => {
    const { store, creates, made } = await draftStore()
    const key = start(store)

    store.edit(key, "Who calls this?")
    expect(store.takeLocal(key)).toEqual({
      place: { path: "greet.ts", side: "new", line: 2 },
      body: "Who calls this?",
    })
    expect(store.views()).toEqual([])

    const sending = start(store)
    save(store, sending, "Why")
    const create = await next(creates)
    expect(store.takeLocal(sending)).toBeUndefined()

    create.proceed()
    await eventually(() => expect(store.views()[0]!.local).toBe(false))
    expect(store.takeLocal(sending)).toBeUndefined()
    expect(made()).toBe(0)
  })

  // Flaky: Timed out at 30s on Windows, then passed on the same seed.
  it.skipIf(process.platform === "win32")(
    "deletes a Draft removed while it is being created, once GitHub gives it an ID",
    async () => {
      const { store, creates, deletes, made, onGitHub } = await draftStore()
      const key = start(store)

      save(store, key, "Why")
      const create = await next(creates)
      store.remove(key)

      expect(made()).toBe(0)

      create.proceed()
      const deletion = await next(deletes)
      expect(deletion.payload).toEqual({ id: onGitHub()[0]!.id })
      deletion.proceed()

      await eventually(() => expect(store.views()).toHaveLength(0))
      expect(onGitHub()).toEqual([])
    },
  )

  it("keeps text whose save failed until a retry saves it", async () => {
    const {
      store,
      updates,
      onGitHub,
      ids: [loaded],
    } = await draftStore(hi)

    save(store, loaded!, "Hi!")
    ;(await next(updates)).answer(Effect.fail(new GitHubUnavailable({ message: "Down" })))

    await eventually(() =>
      expect(store.view(loaded!)?.feedback).toMatchObject({ type: "failed", action: "save" }),
    )
    expect(store.view(loaded!)?.body).toBe("Hi!")
    expect(store.hasUnsaved()).toBe(true)

    store.save(loaded!)
    const retry = await next(updates)

    expect(retry.payload).toEqual({ id: loaded, body: "Hi!" })

    retry.proceed()

    await eventually(() => expect(store.view(loaded!)?.feedback).toEqual({ type: "draft" }))
    expect(store.view(loaded!)?.body).toBe("Hi!")
    expect(store.hasUnsaved()).toBe(false)
    expect(onGitHub()[0]!.body).toBe("Hi!")
  })

  it("locks by saving unsaved text, then ignores changes until unlocked", async () => {
    const {
      store,
      updates,
      made,
      ids: [loaded],
    } = await draftStore(hi)

    store.edit(loaded!, "Hi!")

    const locked = store.lock()

    const update = await next(updates)

    expect(update.payload).toEqual({ id: loaded, body: "Hi!" })

    update.proceed()
    await locked

    expect(store.hasUnsaved()).toBe(false)

    save(store, loaded!, "Hi?")
    store.remove(loaded!)

    expect(store.view(loaded!)).toMatchObject({ body: "Hi!", deleting: false })
    expect(made()).toBe(0)

    store.unlock()
    save(store, loaded!, "Hi?")

    expect((await next(updates)).payload).toEqual({ id: loaded, body: "Hi?" })
  })

  it("locks by also saving text edited while an earlier save was out", async () => {
    const {
      store,
      updates,
      ids: [loaded],
    } = await draftStore(hi)

    save(store, loaded!, "Hi!")
    const first = await next(updates)
    store.edit(loaded!, "Hi?")
    const locked = store.lock()
    first.proceed()

    const second = await next(updates)
    expect(second.payload).toEqual({ id: loaded, body: "Hi?" })
    second.proceed()
    await locked

    expect(store.hasUnsaved()).toBe(false)
  })

  it("saves unsaved text before submitting the Review, then holds no Drafts", async () => {
    const {
      store,
      updates,
      submits,
      workspace,
      onGitHub,
      ids: [loaded],
    } = await draftStore(hi)

    store.edit(loaded!, "Hi!")

    const submitting = store.submit("approve", "LGTM")
    expect(store.submission().type).toBe("draining")
    expect(store.locked()).toBe(true)
    store.edit(loaded!, "Ignored")
    expect(store.view(loaded!)?.body).toBe("Hi!")
    expect(await store.submit("comment", "Duplicate")).toEqual({ type: "blocked" })

    const update = await next(updates)

    expect(update.payload).toEqual({ id: loaded, body: "Hi!" })
    expect(submits).toHaveLength(0)

    update.proceed()
    const submit = await next(submits)
    expect(store.submission().type).toBe("submitting")
    expect(store.locked()).toBe(true)
    expect(await store.submit("comment", "Duplicate")).toEqual({ type: "blocked" })

    expect(submit.payload).toEqual({
      pullRequestId: workspace.pullRequest.id,
      revision,
      decision: "approve",
      summary: "LGTM",
    })

    submit.proceed()

    expect(await submitting).toEqual({ type: "submitted", published: 1 })
    expect(store.views()).toEqual([])
    expect(await store.submit("comment", "Duplicate")).toEqual({ type: "blocked" })
    expect(onGitHub()).toEqual([])
  })

  it("keeps a published Draft on its line, read-only, until Reload replaces the store", async () => {
    const {
      store,
      submits,
      made,
      ids: [loaded],
    } = await draftStore(hi)

    store.start("greet.ts", "new", 3)
    const blank = store.views()[1]!.key

    const submitting = store.submit("comment", "")

    ;(await next(submits)).proceed()
    await submitting

    expect(store.submission()).toEqual({ type: "submitted" })
    expect(store.views()).toEqual([])
    expect(store.view(loaded!)).toMatchObject({ body: "Hi" })
    expect(store.view(blank)).toBeUndefined()
    expect(store.linePlaces().map((place) => place.key)).toEqual([loaded])

    save(store, loaded!, "Hi again")
    store.remove(loaded!)

    expect(store.view(loaded!)?.body).toBe("Hi")
    expect(made()).toBe(0)
  })

  it("records only the Review GitHub takes, with every Draft it published, Flagged drafts included", async () => {
    const {
      store,
      submits,
      recorded,
      workspace,
      ids: [loaded],
    } = await draftStore(hi, flagged)

    const failing = store.submit("approve", "")

    ;(await next(submits)).answer(Effect.fail(new ReviewRejected({ message: "No" })))
    await failing
    expect(store.submission()).toMatchObject({
      type: "editable",
      problem: { title: "GitHub didn't accept the Review", detail: "No" },
    })
    expect(store.locked()).toBe(false)
    store.edit(loaded!, "Still editable")
    expect(store.view(loaded!)?.body).toBe("Still editable")
    store.edit(loaded!, "Hi")

    const submitting = store.submit("comment", "Second try")

    ;(await next(submits)).proceed()
    await submitting

    expect(recorded).toEqual([
      ReviewSubmitted.make({
        pullRequest: recordedPullRequest,
        decision: "comment",
        summary: "Second try",
        drafts: workspace.drafts,
      }),
    ])
  })

  it("keeps every Draft when the Review fails", async () => {
    const { store, submits } = await draftStore(hi)

    const submitting = store.submit("comment", "")

    ;(await next(submits)).answer(Effect.fail(new StaleRevision()))

    expect(await submitting).toMatchObject({ type: "failed", problem: { fixedByReload: true } })
    expect(store.submission().type).toBe("reload-required")
    expect(store.views().map((view) => view.body)).toEqual(["Hi"])
    expect(store.locked()).toBe(false)
  })

  it("holds the submission state, keeping a may-have-submitted failure until the store is replaced", async () => {
    const { store, submits } = await draftStore(hi)

    const submitting = store.submit("approve", "")
    expect(store.submission().type).toBe("draining")

    ;(await next(submits)).answer(Effect.fail(new GitHubUnavailable({ message: "Timed out" })))
    expect(await submitting).toMatchObject({ type: "failed", problem: { fixedByReload: true } })
    expect(await store.submit("approve", "")).toMatchObject({ problem: { fixedByReload: true } })
    store.setSummary("A different summary")
    store.clearSubmitFailure()

    expect(store.submission()).toMatchObject({
      type: "reload-required",
      problem: { fixedByReload: true },
    })
    store.discardUnsaved()
    expect(await store.submit("approve", "")).toMatchObject({ type: "failed" })
    expect(submits).toHaveLength(0)
  })

  it("submits no Review while a Draft hasn't saved to GitHub", async () => {
    const {
      store,
      updates,
      submits,
      ids: [loaded],
    } = await draftStore(hi)

    save(store, loaded!, "Hi!")
    ;(await next(updates)).answer(Effect.fail(new GitHubUnavailable({ message: "Down" })))
    await eventually(() => expect(store.view(loaded!)?.feedback?.type).toBe("failed"))

    expect(await store.submit("approve", "")).toMatchObject({ type: "failed" })
    expect(store.submission()).toMatchObject({
      type: "editable",
      problem: { title: "Some Drafts haven't saved to GitHub" },
    })
    expect(submits).toHaveLength(0)

    store.clearSubmitFailure()
    expect(store.submission()).toEqual({ type: "editable", problem: null })
    expect(store.locked()).toBe(false)
  })

  it.each(["draining", "submitting"])(
    "keeps a hand-off hold after publication finishes from %s",
    async (phase) => {
      const {
        store,
        updates,
        submits,
        ids: [loaded],
      } = await draftStore(hi)

      store.edit(loaded!, "Hi!")
      const submitting = store.submit("approve", "")
      const update = await next(updates)

      if (phase === "submitting") {
        update.proceed()
      }

      const submit = phase === "submitting" ? await next(submits) : null
      expect(store.submission().type).toBe(phase)

      const locked = store.lock().then(() => store.submission().type)

      if (phase === "draining") update.proceed()

      ;(submit ?? (await next(submits))).answer(Effect.fail(new ReviewRejected({ message: "No" })))
      await submitting
      expect(await locked).toBe("editable")

      expect(store.locked()).toBe(true)
      expect(await store.submit("approve", "")).toEqual({ type: "blocked" })
      store.edit(loaded!, "Ignored")
      expect(store.view(loaded!)?.body).toBe("Hi!")

      store.unlock()
      store.edit(loaded!, "Editable")
      expect(store.view(loaded!)?.body).toBe("Editable")
    },
  )
})
