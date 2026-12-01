import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { MANDATE_NOTE, type Note, RULES_NOTE, type Thread } from "@glass/contracts"
import { DateTime, Exit, Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useMinuteClock } from "./Inbox"
import { settledProblem } from "./problems"
import { ago } from "./PullRequestRow"
import { LeadNote, leadNotesAtom, threadsAtom, writeNoteAtom } from "./threadsArea"

export const useLeadNotes = (leadId: string) =>
  Option.getOrElse(AsyncResult.value(useAtomValue(leadNotesAtom(leadId))), () => [])

const purposeOf = (name: string) => {
  if (name === MANDATE_NOTE)
    return "Yours to write. The Lead reads it at the start of every Turn and can't change it."

  if (name === RULES_NOTE)
    return "The standing rules for the Threads the Lead starts. Glass gives them to each new Thread in its first message."

  return "The Lead and the Threads it started read and write it."
}

const noteRow =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-current:bg-accent"

function OpenNote(props: { lead: Thread; note: Note; changedBy: string }) {
  const { lead, note } = props
  const noteAtom = writeNoteAtom(new LeadNote({ leadId: lead.id, name: note.name }))
  const saved = useAtomValue(noteAtom)
  const write = useAtomSet(noteAtom, { mode: "promiseExit" })
  const [draft, setDraft] = useState<string | null>(null)
  const problem = settledProblem(saved)
  const mandate = note.name === MANDATE_NOTE

  const save = async (text: string) => {
    if (Exit.isSuccess(await write(text))) setDraft(null)
  }

  return (
    <section aria-label={note.name} className="flex flex-col gap-2 rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">
        {purposeOf(note.name)} Last changed by {props.changedBy}.
      </p>
      {draft === null ? (
        note.text.trim() === "" ? (
          <p className="text-sm text-muted-foreground">Nothing written yet.</p>
        ) : (
          <p className="text-sm leading-relaxed whitespace-pre-wrap">{note.text}</p>
        )
      ) : (
        <Textarea
          aria-label={`Text of ${note.name}`}
          className="min-h-40 text-sm"
          value={draft}
          readOnly={saved.waiting}
          onChange={(event) => setDraft(event.target.value)}
        />
      )}
      <div className="flex gap-2">
        {draft === null ? (
          <Button size="sm" variant="outline" onClick={() => setDraft(note.text)}>
            Edit
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              disabled={saved.waiting || (mandate && draft.trim() === "")}
              onClick={() => void save(draft)}
            >
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </>
        )}
      </div>
      {draft !== null && problem !== null && (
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
            <button
              type="button"
              aria-current={note.name === openName}
              className={noteRow}
              onClick={() => setOpenName(note.name)}
            >
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{note.name}</span>
              <span className="max-w-1/2 truncate text-xs text-muted-foreground">
                {changedBy(note)} · {ago(DateTime.toDateUtc(note.changedAt), now)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {open !== undefined && (
        <OpenNote key={open.name} lead={lead} note={open} changedBy={changedBy(open)} />
      )}
    </div>
  )
}
