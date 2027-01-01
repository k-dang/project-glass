import {
  type Activity,
  Draft,
  DraftNotFound,
  FlaggedPlace,
  GitHubUnavailable,
  LinePlace,
  ReviewRejected,
  ReviewSubmitted,
  StaleRevision,
} from "@glass/contracts"
import { Effect } from "effect"
import { afterEach, describe, expect, it } from "vite-plus/test"
import { next, park, type ParkedCall, storeRegistry } from "../../test/calls"
import { eventually } from "../../test/eventually"
import { DraftStore } from "./useDrafts"
import { recordedPullRequest, revision, workspace as workspaceWith } from "../../test/workspace"

const hi = new Draft({
  id: "hi",
  path: "greet.ts",
  place: LinePlace.make({ side: "new", line: 2 }),
  body: "Hi",
})

const flagged = new Draft({
  id: "flagged",
  path: "greet.ts",
  place: FlaggedPlace.make({ originalLine: 1, diffHunk: "@@ -1 +1 @@\n-hi\n+hello" }),
  body: "Was this hi?",
})

const stores: Array<DraftStore> = []

afterEach(() => {
  for (const store of stores.splice(0)) store.dispose()
})

const draftStore = (...drafts: ReadonlyArray<Draft>) => {
  const creates: Array<ParkedCall<"CreateDraft">> = []
  const finds: Array<ParkedCall<"FindDrafts">> = []
  const updates: Array<ParkedCall<"UpdateDraft">> = []
  const deletes: Array<ParkedCall<"DeleteDraft">> = []
  const submits: Array<ParkedCall<"SubmitReview">> = []

  const recorded: Array<Activity> = []

  const registry = storeRegistry({
    CreateDraft: park(creates),
    FindDrafts: park(finds),
    UpdateDraft: park(updates),
    DeleteDraft: park(deletes),
    SubmitReview: park(submits),
  })

  const workspace = workspaceWith(drafts)

  const store = new DraftStore(workspace, registry, (activity) => {
    recorded.push(activity)
  })

  stores.push(store)

  return {
    store,
    workspace,
    ids: drafts.map(({ id }) => id),
    creates,
    finds,
    updates,
    deletes,
    submits,
    recorded,
    made: () => creates.length + finds.length + updates.length + deletes.length,
  }
}

const saved = Effect.succeed(
  new Draft({ id: "created", path: hi.path, place: hi.place, body: "Why" }),
)

const lost = Effect.fail(new GitHubUnavailable({ message: "Timed out" }))

const failed = (store: DraftStore, key: string) =>
  eventually(() => expect(store.view(key)?.feedback?.type).toBe("failed"))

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
    } = draftStore(hi, flagged)

    const unmount = store.registry.mount(store.viewsAtom)
    const otherView = store.view(other!)
    const places = store.linePlaces()

    save(store, loaded!, "Hi!")
    expect(store.view(other!)).toBe(otherView)
    expect(store.linePlaces()).toBe(places)

    ;(await next(updates)).answer(Effect.void)
    await eventually(() => expect(store.view(loaded!)?.feedback).toEqual({ type: "draft" }))

    expect(store.view(other!)).toBe(otherView)
    expect(store.linePlaces()).toBe(places)
    unmount()
  })

  it("saves only when asked, sending a save asked for mid-call once that call lands", async () => {
    const { store, creates, updates, made } = draftStore()
    const key = start(store)

    store.edit(key, "Why")
    expect(store.view(key)?.feedback).toEqual({ type: "unsaved" })
    expect(made()).toBe(0)

    store.save(key)
    const create = await next(creates)
    store.edit(key, "Why?")

    expect(create.payload).toMatchObject({ path: "greet.ts", side: "new", line: 2, body: "Why" })

    create.answer(saved)
    await eventually(() => expect(store.view(key)?.feedback).toEqual({ type: "unsaved" }))
    expect(made()).toBe(0)

    save(store, key, "Why??")
    const update = await next(updates)
    save(store, key, "Why???")
    update.answer(Effect.void)

    expect((await next(updates)).payload).toEqual({ id: "created", body: "Why???" })
  })

  it("saves text restored to its last saved version while a save of other text is out", async () => {
    const {
      store,
      updates,
      ids: [loaded],
    } = draftStore(hi)

    save(store, loaded!, "Hi!")
    const update = await next(updates)
    save(store, loaded!, "Hi")
    update.answer(Effect.void)

    expect((await next(updates)).payload).toEqual({ id: loaded, body: "Hi" })
  })

  it("deletes a Draft from GitHub when its text is cleared, keeping its card", async () => {
    const {
      store,
      deletes,
      ids: [loaded],
    } = draftStore(hi)

    save(store, loaded!, "  ")
    const deletion = await next(deletes)
    deletion.answer(Effect.void)

    expect(deletion.payload).toEqual({ id: loaded })
    await eventually(() => expect(store.view(loaded!)?.feedback).toBeNull())
    expect(store.hasUnsaved()).toBe(false)
  })

  it("creates a new Draft from text whose Draft is gone from GitHub", async () => {
    const {
      store,
      creates,
      updates,
      ids: [loaded],
    } = draftStore(hi)

    save(store, loaded!, "Hi!")
    const update = await next(updates)
    update.answer(Effect.fail(new DraftNotFound({ id: loaded! })))

    expect((await next(creates)).payload).toMatchObject({
      path: "greet.ts",
      side: "new",
      line: 2,
      body: "Hi!",
    })
  })

  it("hands off only a Draft GitHub has never seen, dropping it without a call", async () => {
    const { store, creates, made } = draftStore()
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

    create.answer(saved)
    await eventually(() => expect(store.views()[0]!.local).toBe(false))
    expect(store.takeLocal(sending)).toBeUndefined()
    expect(made()).toBe(0)
  })

  it("deletes a Draft removed while it is being created, once GitHub gives it an ID", async () => {
    const { store, creates, deletes, made } = draftStore()
    const key = start(store)

    save(store, key, "Why")
    const create = await next(creates)
    store.remove(key)

    expect(made()).toBe(0)

    create.answer(saved)
    const deletion = await next(deletes)
    expect(deletion.payload).toEqual({ id: "created" })
    deletion.answer(Effect.void)

    await eventually(() => expect(store.views()).toHaveLength(0))
  })

  it("keeps text whose save failed until a retry saves it", async () => {
    const {
      store,
      updates,
      ids: [loaded],
    } = draftStore(hi)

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

    retry.answer(Effect.void)

    await eventually(() => expect(store.view(loaded!)?.feedback).toEqual({ type: "draft" }))
    expect(store.view(loaded!)?.body).toBe("Hi!")
    expect(store.hasUnsaved()).toBe(false)
  })

  it("drains by saving unsaved text, and ignores changes until unlocked", async () => {
    const {
      store,
      updates,
      made,
      ids: [loaded],
    } = draftStore(hi)

    store.edit(loaded!, "Hi!")

    store.lock()
    const drained = store.drain()

    const update = await next(updates)

    expect(update.payload).toEqual({ id: loaded, body: "Hi!" })

    update.answer(Effect.void)
    await drained

    expect(store.hasUnsaved()).toBe(false)

    save(store, loaded!, "Hi?")
    store.remove(loaded!)

    expect(store.view(loaded!)).toMatchObject({ body: "Hi!", deleting: false })
    expect(made()).toBe(0)

    store.unlock()
    save(store, loaded!, "Hi?")

    expect((await next(updates)).payload).toEqual({ id: loaded, body: "Hi?" })
  })

  it("drains by also saving text edited while an earlier save was out", async () => {
    const {
      store,
      updates,
      ids: [loaded],
    } = draftStore(hi)

    save(store, loaded!, "Hi!")
    const first = await next(updates)
    store.edit(loaded!, "Hi?")
    store.lock()
    const drained = store.drain()
    first.answer(Effect.void)

    const second = await next(updates)
    expect(second.payload).toEqual({ id: loaded, body: "Hi?" })
    second.answer(Effect.void)
    await drained

    expect(store.hasUnsaved()).toBe(false)
  })

  it("saves unsaved text before submitting the Review, then holds no Drafts", async () => {
    const {
      store,
      updates,
      submits,
      workspace,
      ids: [loaded],
    } = draftStore(hi)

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

    update.answer(Effect.void)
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

    submit.answer(Effect.void)

    expect(await submitting).toEqual({ type: "submitted", published: 1 })
    expect(store.views()).toEqual([])
    expect(await store.submit("comment", "Duplicate")).toEqual({ type: "blocked" })
  })

  it("keeps a published Draft on its line, read-only, until Reload replaces the store", async () => {
    const {
      store,
      submits,
      made,
      ids: [loaded],
    } = draftStore(hi)

    store.start("greet.ts", "new", 3)
    const blank = store.views()[1]!.key

    const submitting = store.submit("comment", "")

    ;(await next(submits)).answer(Effect.void)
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
    } = draftStore(hi, flagged)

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

    ;(await next(submits)).answer(Effect.void)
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
    const { store, submits } = draftStore(hi)

    const submitting = store.submit("comment", "")

    ;(await next(submits)).answer(Effect.fail(new StaleRevision()))

    expect(await submitting).toMatchObject({ type: "failed", problem: { fixedByReload: true } })
    expect(store.submission().type).toBe("reload-required")
    expect(store.views().map((view) => view.body)).toEqual(["Hi"])
    expect(store.locked()).toBe(false)
  })

  it("holds the submission state, keeping a may-have-submitted failure until the store is replaced", async () => {
    const { store, submits } = draftStore(hi)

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
    } = draftStore(hi)

    save(store, loaded!, "Hi!")
    ;(await next(updates)).answer(Effect.fail(new GitHubUnavailable({ message: "Down" })))
    await failed(store, loaded!)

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

  it("submits no Review while a Flagged draft's text is missing from GitHub, until its card is deleted", async () => {
    const {
      store,
      updates,
      submits,
      recorded,
      ids: [loaded],
    } = draftStore(flagged)

    store.edit(loaded!, "Was this hi on purpose?")

    const blocked = store.submit("comment", "")

    ;(await next(updates)).answer(Effect.fail(new DraftNotFound({ id: loaded! })))

    expect(await blocked).toMatchObject({
      type: "failed",
      problem: { title: "Some Drafts haven't saved to GitHub" },
    })
    expect(submits).toHaveLength(0)
    expect(recorded).toEqual([])
    expect(store.view(loaded!)).toMatchObject({
      body: "Was this hi on purpose?",
      feedback: { type: "unsaved" },
    })

    store.remove(loaded!)

    const submitting = store.submit("comment", "")

    ;(await next(submits)).answer(Effect.void)

    expect(await submitting).toEqual({ type: "submitted", published: 0 })
  })

  it("discards a Flagged draft's text that is missing from GitHub", async () => {
    const {
      store,
      updates,
      ids: [loaded],
    } = draftStore(flagged)

    save(store, loaded!, "Was this hi on purpose?")
    ;(await next(updates)).answer(Effect.fail(new DraftNotFound({ id: loaded! })))
    await eventually(() => expect(store.view(loaded!)?.feedback).toEqual({ type: "unsaved" }))
    expect(store.hasUnsaved()).toBe(true)

    store.discardUnsaved()

    expect(store.views()).toEqual([])
    expect(store.hasUnsaved()).toBe(false)
  })

  it.each(["draining", "submitting"])(
    "keeps a hand-off hold after publication finishes from %s",
    async (phase) => {
      const {
        store,
        updates,
        submits,
        ids: [loaded],
      } = draftStore(hi)

      store.edit(loaded!, "Hi!")
      const submitting = store.submit("approve", "")
      const update = await next(updates)

      if (phase === "submitting") {
        update.answer(Effect.void)
      }

      const submit = phase === "submitting" ? await next(submits) : null
      expect(store.submission().type).toBe(phase)

      store.lock()
      const drained = store.drain().then(() => store.submission().type)

      if (phase === "draining") update.answer(Effect.void)

      ;(submit ?? (await next(submits))).answer(Effect.fail(new ReviewRejected({ message: "No" })))
      await submitting
      expect(await drained).toBe("editable")

      expect(store.locked()).toBe(true)
      expect(await store.submit("approve", "")).toEqual({ type: "blocked" })
      store.edit(loaded!, "Ignored")
      expect(store.view(loaded!)?.body).toBe("Hi!")

      store.unlock()
      store.edit(loaded!, "Editable")
      expect(store.view(loaded!)?.body).toBe("Editable")
    },
  )

  describe("after a lost reply", () => {
    it("retries a creation without making a second Draft", async () => {
      const { store, creates, finds, submits, made } = draftStore()
      const key = start(store)

      save(store, key, "Why")
      ;(await next(creates)).answer(lost)
      await failed(store, key)
      store.save(key)

      const find = await next(finds)
      expect(find.payload).toMatchObject({ path: "greet.ts", side: "new", line: 2, body: "Why" })
      find.answer(Effect.succeed([{ id: "created", body: "Why" }]))
      await eventually(() => expect(store.view(key)?.feedback).toEqual({ type: "draft" }))
      expect(made()).toBe(0)

      const submitting = store.submit("comment", "")

      ;(await next(submits)).answer(Effect.void)
      expect(await submitting).toEqual({ type: "submitted", published: 1 })
    })

    it("deletes a created Draft with its card, holding the Review until it is gone", async () => {
      const { store, creates, finds, deletes, submits } = draftStore()
      const key = start(store)

      save(store, key, "Why")
      ;(await next(creates)).answer(lost)
      await failed(store, key)
      store.remove(key)

      const submitting = store.submit("comment", "")

      ;(await next(finds)).answer(Effect.succeed([{ id: "created", body: "Why" }]))
      const deletion = await next(deletes)
      expect(deletion.payload).toEqual({ id: "created" })
      expect(submits).toHaveLength(0)
      deletion.answer(Effect.void)
      ;(await next(submits)).answer(Effect.void)

      expect(await submitting).toEqual({ type: "submitted", published: 0 })
    })

    it("sends text changed back to its saved version before submitting", async () => {
      const {
        store,
        updates,
        submits,
        ids: [loaded],
      } = draftStore(hi)

      save(store, loaded!, "Hi!")
      ;(await next(updates)).answer(lost)
      await failed(store, loaded!)
      store.edit(loaded!, "Hi")
      expect(store.view(loaded!)?.feedback).toEqual({ type: "unsaved" })

      const submitting = store.submit("comment", "")
      const update = await next(updates)
      expect(update.payload).toEqual({ id: loaded, body: "Hi" })
      expect(submits).toHaveLength(0)
      update.answer(Effect.void)
      ;(await next(submits)).answer(Effect.void)

      expect(await submitting).toEqual({ type: "submitted", published: 1 })
    })

    it("puts back a deleted Draft whose text is typed again before submitting", async () => {
      const {
        store,
        creates,
        updates,
        deletes,
        submits,
        ids: [loaded],
      } = draftStore(hi)

      save(store, loaded!, "")
      ;(await next(deletes)).answer(lost)
      await failed(store, loaded!)
      store.edit(loaded!, "Hi")

      const submitting = store.submit("comment", "")

      ;(await next(updates)).answer(Effect.fail(new DraftNotFound({ id: loaded! })))
      const create = await next(creates)
      expect(create.payload).toMatchObject({ body: "Hi" })
      expect(submits).toHaveLength(0)
      create.answer(Effect.succeed(hi))
      ;(await next(submits)).answer(Effect.void)

      expect(await submitting).toEqual({ type: "submitted", published: 1 })
    })

    it("gives two cards with the same text a Draft each when both look at once", async () => {
      const { store, creates, finds } = draftStore()

      store.add("greet.ts", "new", 2, "Why")
      store.add("greet.ts", "new", 2, "Why")

      const [one, two] = store.views().map(({ key }) => key)

      ;(await next(creates)).answer(lost)
      ;(await next(creates)).answer(lost)
      await failed(store, one!)
      await failed(store, two!)
      store.save(one!)
      store.save(two!)

      const finding = [await next(finds), await next(finds)]

      for (const find of finding) find.answer(Effect.succeed([{ id: "only", body: "Why" }]))

      expect((await next(creates)).payload).toMatchObject({ body: "Why" })
      expect(creates).toHaveLength(0)
    })
  })
})
