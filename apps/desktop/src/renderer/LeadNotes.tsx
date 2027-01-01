import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  isInstructionNote,
  MANDATE_NOTE,
  type Note,
  RULES_NOTE,
  type Thread,
} from "@glass/contracts"
import { DateTime, Exit, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Plus } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Suggestion, Suggestions } from "@/components/ui/suggestion"
import { Textarea } from "@/components/ui/textarea"
import { ago, useMinuteClock } from "./age"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { settledProblem } from "./problems"
import { ThreadMarkdown } from "./TurnParts"
import { WarningNote } from "./WarningNote"
import { deleteNoteAtom, LeadNote, leadNotesAtom, threadsAtom, writeNoteAtom } from "./threadsArea"

export const useLeadNotes = (leadId: string) =>
  Option.getOrElse(AsyncResult.value(useAtomValue(leadNotesAtom(leadId))), () => [])

const purposeOf = (name: string) => {
  if (name === MANDATE_NOTE)
    return "Tell your Lead what to look after in chat. It keeps this up to date and reads it every turn. Only you can revise text you save here."

  if (name === RULES_NOTE)
    return "Tell your Lead which rules to give new Threads. Changes apply when a Thread starts. Only you can revise text you save here."

  return "The Lead and the Threads it started read and write it."
}

const freshCheckOpening = "Before you open a PR that changes behavior"

const freshCheckRule = `${freshCheckOpening}, start a subagent to check it. Give it your task word for word and the base branch, but not your own summary or reasoning. Have it run the change and report where it misses the task. Fix what it finds. In the PR description, say what the check found, what you fixed, and what you rejected and why. Skip this for small mechanical changes.`

const withFreshCheck = (rules: string) =>
  [rules.trimEnd(), freshCheckRule].filter(Boolean).join("\n\n")

const noteRow =
  "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-current:bg-accent"

interface Editing {
  readonly base: number
  readonly draft: string
  readonly atEnd: boolean
}

const focusEnd = (text: HTMLTextAreaElement | null) => {
  text?.focus({ preventScroll: true })
  text?.scrollIntoView({ block: "end" })
  text?.setSelectionRange(text.value.length, text.value.length)
}

function ChangedUnderDraft(props: { note: Note; changedBy: string; onKeep: () => void }) {
  const { note, changedBy, onKeep } = props

  return (
    <WarningNote
      action={
        <Button size="sm" variant="outline" onClick={onKeep}>
          Keep my draft over it
        </Button>
      }
    >
      {note.name} changed while you were editing it, by {changedBy}. It now reads:
      <span className="mt-1 block whitespace-pre-wrap text-foreground">
        {note.text.trim() === "" ? "Nothing written yet." : note.text}
      </span>
    </WarningNote>
  )
}

function DeleteNote(props: { lead: Thread; note: Note }) {
  const { lead, note } = props
  const deletion = deleteNoteAtom(new LeadNote({ leadId: lead.id, name: note.name }))
  const deleted = useAtomValue(deletion)
  const remove = useAtomSet(deletion)
  const [askedAt, setAskedAt] = useState<number | null>(null)
  const problem = settledProblem(deleted)

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={deleted.waiting}
        onClick={() => {
          remove(Atom.Reset)
          setAskedAt(note.version)
        }}
      >
        Delete
      </Button>
      {problem !== null && (
        <p role="alert" className="self-center text-xs text-destructive">
          {problem.detail}
        </p>
      )}
      <ConfirmationDialog
        open={askedAt !== null}
        title={`Delete ${note.name}?`}
        description="Glass deletes this Note for good. The Lead and the Threads it started can no longer read it."
        confirmLabel="Delete Note"
        onConfirm={() => {
          if (askedAt !== null) remove(askedAt)
          setAskedAt(null)
        }}
        onCancel={() => setAskedAt(null)}
      />
    </>
  )
}

function OpenNote(props: { lead: Thread; note: Note; deleted: boolean; changedBy: string }) {
  const { lead, note, deleted } = props
  const noteAtom = writeNoteAtom(new LeadNote({ leadId: lead.id, name: note.name }))
  const saved = useAtomValue(noteAtom)
  const write = useAtomSet(noteAtom, { mode: "promiseExit" })
  const forgetSave = useAtomSet(noteAtom)
  const [editing, setEditing] = useState<Editing | null>(null)
  const problem = settledProblem(saved)
  const mandate = note.name === MANDATE_NOTE

  const edit = (draft: string, atEnd: boolean) => {
    forgetSave(Atom.Reset)
    setEditing({ base: note.version, draft, atEnd })
  }

  const save = async ({ base, draft }: Editing) => {
    if (Exit.isSuccess(await write({ text: draft, version: deleted ? null : base })))
      setEditing(null)
  }

  if (deleted && editing === null) return null

  return (
    <section aria-label={note.name} className="flex flex-col gap-2 rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">
        {purposeOf(note.name)} Last changed by {props.changedBy}.
      </p>
      {editing === null ? (
        note.text.trim() === "" ? (
          <p className="text-sm text-muted-foreground">Nothing written yet.</p>
        ) : (
          <ThreadMarkdown text={note.text} leadText />
        )
      ) : (
        <Textarea
          ref={editing.atEnd ? focusEnd : undefined}
          aria-label={`Text of ${note.name}`}
          className="min-h-40 scroll-mb-16 text-sm"
          value={editing.draft}
          readOnly={saved.waiting}
          onChange={(event) => setEditing({ ...editing, draft: event.target.value })}
        />
      )}
      {editing === null && note.name === RULES_NOTE && !note.text.includes(freshCheckOpening) && (
        <Suggestions>
          <Suggestion
            disabled={saved.waiting}
            onClick={() => edit(withFreshCheck(note.text), true)}
          >
            <Plus aria-hidden />
            Fresh check before PRs
          </Suggestion>
        </Suggestions>
      )}
      {deleted && !saved.waiting && (
        <WarningNote>
          {note.name} was deleted while you were editing it. Save to add it again with your draft.
        </WarningNote>
      )}
      {editing !== null && !deleted && !saved.waiting && editing.base !== note.version && (
        <ChangedUnderDraft
          note={note}
          changedBy={props.changedBy}
          onKeep={() => {
            forgetSave(Atom.Reset)
            setEditing({ ...editing, base: note.version })
          }}
        />
      )}
      <div className="flex gap-2">
        {editing === null ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={saved.waiting}
              onClick={() => edit(note.text, false)}
            >
              Edit
            </Button>
            {!isInstructionNote(note.name) && <DeleteNote lead={lead} note={note} />}
          </>
        ) : (
          <>
            <Button
              size="sm"
              disabled={saved.waiting || (mandate && editing.draft.trim() === "")}
              onClick={() => void save(editing)}
            >
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={saved.waiting}
              onClick={() => setEditing(null)}
            >
              Cancel
            </Button>
          </>
        )}
      </div>
      {editing !== null && problem !== null && (
        <p role="alert" className="text-xs text-destructive">
          {problem.detail}
        </p>
      )}
    </section>
  )
}

export function LeadNotes(props: { lead: Thread; notes: ReadonlyArray<Note> }) {
  const { lead, notes } = props
  const [openName, setOpenName] = useState(MANDATE_NOTE)
  const now = useMinuteClock()
  const threads = Option.getOrElse(AsyncResult.value(useAtomValue(threadsAtom)), () => [])
  const found = notes.find(({ name }) => name === openName)
  const [lastFound, setLastFound] = useState(found)

  if (found !== undefined && found !== lastFound) setLastFound(found)

  const open = found ?? (lastFound?.name === openName ? lastFound : undefined)

  const changedBy = ({ changedBy: id }: Note) =>
    id === null
      ? "you"
      : (threads.find((thread) => thread.id === id)?.name ?? "a Thread since removed")

  return (
    <div className="flex flex-col gap-3">
      <ul aria-label="Notes" className="flex flex-col gap-0.5">
        {notes.map((note) => (
          <li key={note.name}>
            <Button
              variant="bare"
              aria-current={note.name === openName}
              className={noteRow}
              onClick={() => setOpenName(note.name)}
            >
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{note.name}</span>
              <span className="max-w-1/2 truncate text-xs text-muted-foreground">
                {changedBy(note)} · {ago(DateTime.toDateUtc(note.changedAt), now)}
              </span>
            </Button>
          </li>
        ))}
      </ul>
      {open !== undefined && (
        <OpenNote
          key={open.name}
          lead={lead}
          note={open}
          deleted={found === undefined}
          changedBy={changedBy(open)}
        />
      )}
    </div>
  )
}
