import { useAtom } from "@effect/atom-react"
import {
  type PullRequest,
  type PullRequestWorkspace,
  type SavedDescription,
  withDescription,
} from "@glass/contracts"
import { Cause, Exit, Option, Predicate } from "effect"
import { Atom } from "effect/reactivity"
import { LoaderCircle, Pencil } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Textarea } from "@/components/ui/textarea"
import { Backend, backendRuntime } from "./backend"
import { ProblemAlert } from "./ProblemAlert"
import { type Problem, problemOf } from "./problems"
import { PullRequestDescription } from "./PullRequestDescription"
import { shortcutLabel } from "./shortcutLabel"
import type { Reactions } from "./workspaceFeedback"

interface DescriptionEdit {
  readonly previous: string
  readonly text: string
  readonly failure: { readonly problem: Problem; readonly replaces: string | null } | null
}

const editAtom = Atom.family((_pullRequestId: string) =>
  Atom.make<DescriptionEdit | null>(null).pipe(Atom.keepAlive),
)

const saveAtom = Atom.family((pullRequestId: string) =>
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
  workspace: PullRequestWorkspace
  pullRequest: PullRequest
  reactions: Reactions
  onReload: () => void
}) {
  const { workspace } = props
  const [edit, setEdit] = useAtom(editAtom(props.pullRequest.id))

  const [{ waiting: saving }, send] = useAtom(saveAtom(props.pullRequest.id), {
    mode: "promiseExit",
  })

  const [saved, setSaved] = useState<{
    readonly workspace: PullRequestWorkspace
    readonly description: SavedDescription
  } | null>(null)

  const pullRequest =
    saved?.workspace === workspace
      ? withDescription(props.pullRequest, saved.description)
      : props.pullRequest

  if (edit === null) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex min-h-6 items-center justify-between">
          <h4 className="text-xs font-medium text-muted-foreground">Description</h4>
          {pullRequest.viewerCanUpdate && (
            <Button
              variant="ghost"
              size="xs"
              aria-label="Edit description"
              onClick={() =>
                setEdit({
                  previous: pullRequest.description,
                  text: pullRequest.description,
                  failure: null,
                })
              }
            >
              <Pencil data-icon="inline-start" aria-hidden />
              Edit
            </Button>
          )}
        </div>
        <PullRequestDescription pullRequest={pullRequest} reactions={props.reactions} />
      </div>
    )
  }

  const { previous, text, failure } = edit
  const replaces = failure?.replaces ?? null
  const canSave = !saving && replaces === null && text !== previous

  const save = async (over: string) => {
    setEdit({ previous: over, text, failure: null })
    const exit = await send({ previous: over, description: text })

    if (Exit.isFailure(exit)) {
      const error = Option.getOrNull(Cause.findErrorOption(exit.cause))

      setEdit({
        previous: over,
        text,
        failure: {
          problem: problemOf(exit.cause),
          replaces: Predicate.isTagged(error, "DescriptionChanged") ? error.current : null,
        },
      })

      return
    }

    setSaved({ workspace, description: exit.value })
    setEdit(null)
    props.onReload()
  }

  const cancel = () => {
    setEdit(null)

    if (replaces !== null) props.onReload()
  }

  return (
    <div className="flex flex-col gap-3">
      <Textarea
        ref={focusStart}
        aria-label="Description"
        className="max-h-[60vh] min-h-40 font-mono"
        value={text}
        readOnly={saving}
        onChange={(event) => setEdit({ ...edit, text: event.target.value })}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.key !== "Enter") return

          if (!event.metaKey && !event.ctrlKey) return

          event.preventDefault()

          if (canSave) void save(previous)
        }}
      />
      {failure !== null && (
        <ProblemAlert
          problem={failure.problem}
          action={
            replaces === null ? undefined : { label: "Replace it", run: () => void save(replaces) }
          }
        />
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={saving} onClick={cancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={!canSave} onClick={() => void save(previous)}>
          {saving && <LoaderCircle data-icon="inline-start" className="animate-spin" aria-hidden />}
          {saving ? "Saving…" : "Save"}
          {!saving && <Kbd>{shortcutLabel("↵")}</Kbd>}
        </Button>
      </div>
    </div>
  )
}
