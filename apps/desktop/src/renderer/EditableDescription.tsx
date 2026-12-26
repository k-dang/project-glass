import { useAtom, useAtomSet } from "@effect/atom-react"
import type { PullRequest } from "@glass/contracts"
import { Cause, type DateTime, Exit, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { LoaderCircle, Pencil } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Textarea } from "@/components/ui/textarea"
import { Backend, backendRuntime } from "./backend"
import { descriptionSaveAtom } from "./liveStatus"
import { ProblemAlert } from "./ProblemAlert"
import { settledProblem } from "./problems"
import { PullRequestDescription } from "./PullRequestDescription"
import { shortcutLabel } from "./shortcutLabel"
import { submitOnShortcut } from "./submitShortcut"
import type { Reactions } from "./workspaceFeedback"

interface DescriptionEdit {
  readonly previous: string
  readonly text: string
}

const editAtom = Atom.family((_pullRequestId: string) =>
  Atom.make<DescriptionEdit | null>(null).pipe(Atom.keepAlive),
)

const updateAtom = Atom.family((pullRequestId: string) =>
  backendRuntime
    .fn((request: { readonly previous: string; readonly description: string }) =>
      Backend.use((backend) => backend.UpdatePullRequestDescription({ pullRequestId, ...request })),
    )
    .pipe(Atom.keepAlive),
)

const focusStart = (field: HTMLTextAreaElement | null) => {
  field?.setSelectionRange(0, 0)
  field?.focus({ preventScroll: true })
}

export function EditableDescription(props: {
  pullRequest: PullRequest
  updatedAt: DateTime.Utc
  reactions: Reactions
  onReload: () => void
}) {
  const { pullRequest } = props
  const [edit, setEdit] = useAtom(editAtom(pullRequest.id))
  const [update, send] = useAtom(updateAtom(pullRequest.id), { mode: "promiseExit" })
  const forgetUpdate = useAtomSet(updateAtom(pullRequest.id))
  const setDescriptionSave = useAtomSet(descriptionSaveAtom(pullRequest.id))

  if (edit === null) {
    const startEditing = () => {
      forgetUpdate(Atom.Reset)
      setEdit({ previous: pullRequest.description, text: pullRequest.description })
    }

    return (
      <div className="flex flex-col gap-2">
        <div className="flex min-h-6 items-center justify-between">
          <h4 className="text-xs font-medium text-muted-foreground">Description</h4>
          {pullRequest.viewerCanUpdate && (
            <Button variant="ghost" size="xs" aria-label="Edit description" onClick={startEditing}>
              <Pencil data-icon="inline-start" aria-hidden />
              Edit
            </Button>
          )}
        </div>
        <PullRequestDescription pullRequest={pullRequest} reactions={props.reactions} />
      </div>
    )
  }

  const { previous, text } = edit
  const saving = update.waiting
  const problem = settledProblem(update)

  const error =
    problem !== null && AsyncResult.isFailure(update)
      ? Option.getOrNull(Cause.findErrorOption(update.cause))
      : null

  const changed = Predicate.isTagged(error, "DescriptionChanged") ? error : null
  const canSave = !saving && changed === null && text !== previous

  const save = async (over: string) => {
    setEdit({ previous: over, text })
    const exit = await send({ previous: over, description: text })

    if (Exit.isFailure(exit)) return

    setDescriptionSave({ over: props.updatedAt, saved: exit.value })
    setEdit(null)
    props.onReload()
  }

  const cancel = () => {
    setEdit(null)

    if (changed !== null) props.onReload()
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()

        if (canSave) void save(previous)
      }}
    >
      <Textarea
        ref={focusStart}
        aria-label="Description"
        className="max-h-[60vh] min-h-40 font-mono"
        value={text}
        readOnly={saving}
        onChange={(event) => setEdit({ previous, text: event.target.value })}
        onKeyDown={submitOnShortcut}
      />
      {problem !== null && (
        <ProblemAlert
          problem={problem}
          action={
            changed === null
              ? undefined
              : { label: "Replace it", run: () => void save(changed.current) }
          }
        />
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={cancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!canSave}>
          {saving && <LoaderCircle data-icon="inline-start" className="animate-spin" aria-hidden />}
          {saving ? "Saving…" : "Save"}
          {!saving && <Kbd>{shortcutLabel("↵")}</Kbd>}
        </Button>
      </div>
    </form>
  )
}
