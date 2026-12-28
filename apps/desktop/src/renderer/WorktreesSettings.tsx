import { useAtom, useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { Effect, Exit, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useId, useState } from "react"
import { Input } from "@/components/ui/input"
import { Backend, backendRuntime } from "./backend"
import { settledProblem } from "./problems"
import { noteSaved } from "./savedSetting"
import { SettingAlert, SettingLoading, SettingRow, SettingsGroup } from "./SettingsPage"

const folderAtom = Atom.optimistic(
  backendRuntime.atom(Backend.use((backend) => backend.GetWorktreesFolder())),
).pipe(Atom.keepAlive)

const saveAtom = folderAtom.pipe(
  Atom.optimisticFn({
    reducer: (_current, next: string | null) => AsyncResult.success(next),
    fn: backendRuntime.fn((folder: string | null, get) =>
      Backend.use((backend) => backend.SetWorktreesFolder({ folder })).pipe(
        Effect.tap(() => noteSaved(get)),
      ),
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
    <SettingsGroup title="Worktrees">
      {loadProblem !== null && (
        <SettingAlert problem={loadProblem} action={{ label: "Try again", run: reload }} />
      )}
      {Option.isNone(loaded) ? (
        loadProblem === null && <SettingLoading>Loading the worktrees folder…</SettingLoading>
      ) : (
        <SettingRow
          label="Worktrees folder"
          description="Where Glass makes the worktree for each new Thread on this device. Threads you already have stay where they are."
          controlId={id}
          wide
        >
          <Input
            id={id}
            value={draft ?? loaded.value ?? ""}
            placeholder="Glass's own data folder"
            spellCheck={false}
            readOnly={saved.waiting}
            aria-describedby={`${id}-description`}
            aria-invalid={saveProblem !== null || undefined}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => void commit()}
            onKeyDown={(event) => {
              if (event.key === "Enter") void commit()
            }}
            className="font-mono text-xs md:text-xs"
          />
        </SettingRow>
      )}
      {saveProblem !== null && <SettingAlert problem={saveProblem} />}
    </SettingsGroup>
  )
}
