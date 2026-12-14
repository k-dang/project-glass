import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { MANDATE_NOTE, type Note, RULES_NOTE, type Thread } from "@glass/contracts"
import { DateTime, Exit, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { ago, useMinuteClock } from "./age"
import { settledProblem } from "./problems"
import { WarningNote } from "./WarningNote"
import { LeadNote, leadNotesAtom, threadsAtom, writeNoteAtom } from "./threadsArea"

export const useLeadNotes = (leadId: string) =>
  Option.getOrElse(AsyncResult.value(useAtomValue(leadNotesAtom(leadId))), () => [])

const purposeOf = (name: string) => {
  if (name === MANDATE_NOTE)
    return "Tell your Lead what to look after in chat. It keeps this up to date and reads it every turn. Only you can revise text you save here."

  if (name === RULES_NOTE)
    return "Tell your Lead which rules to give new Threads. Changes apply when a Thread starts. Only you can revise text you save here."

  return "The Lead and the Threads it started read and write it."
}

const noteRow =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-current:bg-accent"

interface Editing {
  readonly base: number
  readonly draft: string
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

function OpenNote(props: { lead: Thread; note: Note; changedBy: string }) {
  const { lead, note } = props
  const noteAtom = writeNoteAtom(new LeadNote({ leadId: lead.id, name: note.name }))
  const saved = useAtomValue(noteAtom)
  const write = useAtomSet(noteAtom, { mode: "promiseExit" })
  const forgetSave = useAtomSet(noteAtom)
  const [editing, setEditing] = useState<Editing | null>(null)
  const problem = settledProblem(saved)
  const mandate = note.name === MANDATE_NOTE

  const save = async ({ base, draft }: Editing) => {
    if (Exit.isSuccess(await write({ text: draft, version: base }))) setEditing(null)
  }

  return (
    <section aria-label={note.name} className="flex flex-col gap-2 rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">
        {purposeOf(note.name)} Last changed by {props.changedBy}.
      </p>
      {editing === null ? (
        note.text.trim() === "" ? (
          <p className="text-sm text-muted-foreground">Nothing written yet.</p>
        ) : (
          <p className="text-sm leading-relaxed whitespace-pre-wrap">{note.text}</p>
        )
      ) : (
        <Textarea
          aria-label={`Text of ${note.name}`}
          className="min-h-40 text-sm"
          value={editing.draft}
          readOnly={saved.waiting}
          onChange={(event) => setEditing({ ...editing, draft: event.target.value })}
        />
      )}
      {editing !== null && !saved.waiting && editing.base !== note.version && (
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
          <Button
            size="sm"
            variant="outline"
            disabled={saved.waiting}
            onClick={() => {
              forgetSave(Atom.Reset)
              setEditing({ base: note.version, draft: note.text })
            }}
          >
            Edit
          </Button>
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
  const open = notes.find(({ name }) => name === openName)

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
        <OpenNote key={open.name} lead={lead} note={open} changedBy={changedBy(open)} />
      )}
    </div>
  )
}
