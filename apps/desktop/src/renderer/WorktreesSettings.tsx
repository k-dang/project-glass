import { useAtom, useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { Exit, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useId, useState } from "react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Backend, backendRuntime } from "./backend"
import { ProblemAlert } from "./ProblemAlert"
import { settledProblem } from "./problems"
import { SettingsSection } from "./SettingsSection"

const folderAtom = Atom.optimistic(
  backendRuntime.atom(Backend.use((backend) => backend.GetWorktreesFolder())),
).pipe(Atom.keepAlive)

const saveAtom = folderAtom.pipe(
  Atom.optimisticFn({
    reducer: (_current, next: string | null) => AsyncResult.success(next),
    fn: backendRuntime.fn((folder: string | null) =>
      Backend.use((backend) => backend.SetWorktreesFolder({ folder })),
    ),
  }),
)

export function WorktreesSettings() {
  const result = useAtomValue(folderAtom)
  const reload = useAtomRefresh(folderAtom)
  const [saved, save] = useAtom(saveAtom, { mode: "promiseExit" })
  const id = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const loaded = AsyncResult.value(result)
  const loadProblem = settledProblem(result)
  const saveProblem = settledProblem(saved)

  const commit = async () => {
    if (draft === null || saved.waiting) return

    const trimmed = draft.trim()
    const exit = await save(trimmed === "" ? null : trimmed)

    if (Exit.isSuccess(exit)) setDraft(null)
  }

  return (
    <SettingsSection
      title="Worktrees"
      description="Where Glass makes the worktree for each new Thread on this device. Threads you already have stay where they are."
    >
      {loadProblem !== null && (
        <ProblemAlert problem={loadProblem} action={{ label: "Try again", run: reload }} />
      )}
      {Option.isNone(loaded) ? (
        loadProblem === null && <output aria-busy>Loading the worktrees folder…</output>
      ) : (
        <div className="flex flex-col gap-2">
          <Label htmlFor={id}>Worktrees folder</Label>
          <Input
            id={id}
            value={draft ?? loaded.value ?? ""}
            placeholder="Glass's own data folder"
            spellCheck={false}
            readOnly={saved.waiting}
            aria-invalid={saveProblem !== null || undefined}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => void commit()}
            onKeyDown={(event) => {
              if (event.key === "Enter") void commit()
            }}
            className="font-mono text-xs md:text-xs"
          />
        </div>
      )}
      {saveProblem !== null && <ProblemAlert problem={saveProblem} />}
    </SettingsSection>
  )
}
