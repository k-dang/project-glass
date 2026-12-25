import { FlaggedPlace, LinePlace } from "@glass/contracts"
import { expect, it } from "vite-plus/test"
import { type DraftEntry, type DraftEvent, draftView, isUnsaved, stepDraft } from "./draftSync"

const local: DraftEntry = {
  key: "new-1",
  path: "greet.ts",
  place: LinePlace.make({ side: "new", line: 2 }),
  body: "First",
  saved: null,
  unsure: null,
  intent: "edit",
  sync: { type: "idle" },
}

const saved: DraftEntry = { ...local, saved: { id: "D1", body: "Original" } }

const problem = { title: "Couldn't save", detail: "GitHub is unavailable" }

const refused: DraftEvent = { type: "failed", problem, lost: false }

const lost: DraftEvent = { type: "failed", problem, lost: true }

const run = (from: DraftEntry, ...events: ReadonlyArray<DraftEvent>) =>
  events.reduce<ReturnType<typeof stepDraft>>(({ entry }, event) => stepDraft(entry!, event), {
    entry: from,
    write: null,
  })

const place = { path: "greet.ts", side: "new", line: 2 }

it("drops a local Draft removed during a failed creation without another call", () => {
  const writing = stepDraft(local, { type: "save" })
  const removing = stepDraft(writing.entry!, { type: "remove" })
  const settled = stepDraft(removing.entry!, refused)

  expect(removing.write).toBeNull()
  expect(settled).toEqual({ entry: null, write: null })
})

it("deletes the confirmed Draft after an update fails while removal is requested", () => {
  const writing = stepDraft(saved, { type: "save" })
  const removing = stepDraft(writing.entry!, { type: "remove" })
  const settled = stepDraft(removing.entry!, refused)

  expect(removing.write).toBeNull()
  expect(settled.write).toEqual({ type: "delete", id: "D1" })
  expect(draftView(settled.entry!)).toMatchObject({
    deleting: true,
    feedback: { type: "sending", action: "delete" },
  })
})

it("keeps a failed deletion until an explicit retry, then removes the Draft", () => {
  const removing = stepDraft(saved, { type: "remove" })
  const failed = stepDraft(removing.entry!, refused)

  expect(failed.write).toBeNull()
  expect(draftView(failed.entry!)).toMatchObject({
    deleting: true,
    feedback: { type: "failed", action: "delete", problem },
  })

  const retry = stepDraft(failed.entry!, { type: "save" })

  expect(retry.write).toEqual({ type: "delete", id: "D1" })
  expect(stepDraft(retry.entry!, { type: "saved", saved: null })).toEqual({
    entry: null,
    write: null,
  })
})

it("creates the latest text after clearing a saved Draft and retyping during deletion", () => {
  const cleared = stepDraft(saved, { type: "edit", body: "" })
  const deleting = stepDraft(cleared.entry!, { type: "save" })
  const retyped = stepDraft(deleting.entry!, { type: "edit", body: "Replacement" })
  const requested = stepDraft(retyped.entry!, { type: "save" })

  expect(deleting.write).toEqual({ type: "delete", id: "D1" })
  expect(requested.write).toBeNull()
  expect(stepDraft(requested.entry!, { type: "saved", saved: null }).write).toEqual({
    type: "create",
    path: "greet.ts",
    side: "new",
    line: 2,
    body: "Replacement",
  })
})

it("retains a missing Flagged draft's text without recreating it on an invalid line", () => {
  const flagged: DraftEntry = {
    ...saved,
    place: FlaggedPlace.make({ originalLine: 2, diffHunk: "" }),
  }

  const writing = stepDraft(flagged, { type: "save" })
  const missing = stepDraft(writing.entry!, { type: "missing" })

  expect(writing.write).toEqual({ type: "update", id: "D1", body: "First" })
  expect(missing.write).toBeNull()
  expect(draftView(missing.entry!)).toMatchObject({
    body: "First",
    feedback: { type: "unsaved" },
    local: true,
  })
})

it("looks for a Draft whose creation got no answer before creating it again", () => {
  const retry = run(local, { type: "save" }, lost, { type: "save" })

  expect(retry.write).toEqual({ type: "find", ...place, body: "First" })
  expect(draftView(retry.entry!).local).toBe(false)

  const found = stepDraft(retry.entry!, { type: "saved", saved: { id: "D1", body: "First" } })

  expect(found.write).toBeNull()
  expect(draftView(found.entry!).feedback).toEqual({ type: "draft" })
  expect(stepDraft(retry.entry!, { type: "saved", saved: null }).write).toEqual({
    type: "create",
    ...place,
    body: "First",
  })
})

it("looks for the text it sent, then updates it to the text typed since", () => {
  const retry = run(local, { type: "save" }, { type: "edit", body: "Second" }, lost, {
    type: "save",
  })

  expect(retry.write).toEqual({ type: "find", ...place, body: "First" })
  expect(
    stepDraft(retry.entry!, { type: "saved", saved: { id: "D1", body: "First" } }).write,
  ).toEqual({ type: "update", id: "D1", body: "Second" })
})

it("deletes a card whose creation got no answer only once GitHub shows whether it has the Draft", () => {
  const removing = run(local, { type: "save" }, lost, { type: "remove" })

  expect(removing.write).toEqual({ type: "find", ...place, body: "First" })
  expect(draftView(removing.entry!).feedback).toEqual({ type: "sending", action: "delete" })
  expect(
    stepDraft(removing.entry!, { type: "saved", saved: { id: "D1", body: "First" } }).write,
  ).toEqual({ type: "delete", id: "D1" })
  expect(stepDraft(removing.entry!, { type: "saved", saved: null })).toEqual({
    entry: null,
    write: null,
  })

  const unanswered = stepDraft(removing.entry!, lost)

  expect(unanswered.write).toBeNull()
  expect(draftView(unanswered.entry!).feedback).toMatchObject({ type: "failed", action: "delete" })
})

it("discards a Draft whose creation got no answer by deleting it from GitHub", () => {
  const discarding = run(local, { type: "save" }, lost, { type: "discard" })

  expect(discarding.write).toEqual({ type: "find", ...place, body: "First" })
  expect(draftView(discarding.entry!).deleting).toBe(true)
  expect(run(local, { type: "save" }, refused, { type: "discard" })).toEqual({
    entry: null,
    write: null,
  })
})

it("sends text changed back to its saved version after an update got no answer", () => {
  const undone = run(saved, { type: "save" }, lost, { type: "edit", body: "Original" })

  expect(isUnsaved(undone.entry!)).toBe(true)
  expect(stepDraft(undone.entry!, { type: "save" }).write).toEqual({
    type: "update",
    id: "D1",
    body: "Original",
  })
})

it("sends the old text typed again after a deletion got no answer, creating it if it is gone", () => {
  const retyped = run(saved, { type: "edit", body: "" }, { type: "save" }, lost, {
    type: "edit",
    body: "Original",
  })

  expect(isUnsaved(retyped.entry!)).toBe(true)

  const sending = stepDraft(retyped.entry!, { type: "save" })

  expect(sending.write).toEqual({ type: "update", id: "D1", body: "Original" })
  expect(stepDraft(sending.entry!, { type: "missing" }).write).toEqual({
    type: "create",
    ...place,
    body: "Original",
  })
})
