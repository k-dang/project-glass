import { useAtom, useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { Exit, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useState } from "react"
import { Input } from "@/components/ui/input"
import { Backend, backendRuntime } from "./backend"
import { settledProblem } from "./problems"
import { savingFn } from "./savedSetting"
import { SettingAlert, SettingField, SettingLoading, SettingsGroup } from "./SettingsPage"

const folderAtom = Atom.optimistic(
  backendRuntime.atom(Backend.use((backend) => backend.GetWorktreesFolder())),
).pipe(Atom.keepAlive)

const saveAtom = folderAtom.pipe(
  Atom.optimisticFn({
    reducer: (_current, next: string | null) => AsyncResult.success(next),
    fn: savingFn((folder: string | null) =>
      Backend.use((backend) => backend.SetWorktreesFolder({ folder })),
    ),
  }),
  Atom.keepAlive,
)

const unsavedAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive)

export function WorktreesSettings() {
  const result = useAtomValue(folderAtom)
  const reload = useAtomRefresh(folderAtom)
  const [saved, save] = useAtom(saveAtom, { mode: "promiseExit" })
  const [unsaved, setUnsaved] = useAtom(unsavedAtom)
  const [typed, setTyped] = useState<string | null>(null)
  const draft = typed ?? unsaved
  const loaded = AsyncResult.value(result)
  const loadProblem = settledProblem(result)
  const saveProblem = settledProblem(saved)

  const commit = async () => {
    if (draft === null || saved.waiting) return

    setUnsaved(draft)
    setTyped(null)

    const trimmed = draft.trim()
    const exit = await save(trimmed === "" ? null : trimmed)

    if (Exit.isSuccess(exit)) setUnsaved(null)
  }

  return (
    <SettingsGroup title="Worktrees">
      {loadProblem !== null && (
        <SettingAlert problem={loadProblem} action={{ label: "Try again", run: reload }} />
      )}
      {Option.isNone(loaded) ? (
        loadProblem === null && <SettingLoading>Loading the worktrees folder…</SettingLoading>
      ) : (
        <SettingField
          setting="worktrees-folder"
          description="Where Glass makes the worktree for each new Thread on this device. Threads you already have stay where they are."
          wide
        >
          <Input
            value={draft ?? loaded.value ?? ""}
            placeholder="Glass's own data folder"
            spellCheck={false}
            readOnly={saved.waiting}
            aria-invalid={saveProblem !== null || undefined}
            onChange={(event) => setTyped(event.target.value)}
            onBlur={() => void commit()}
            onKeyDown={(event) => {
              if (event.key === "Enter") void commit()
            }}
            className="font-mono text-xs md:text-xs"
          />
        </SettingField>
      )}
      {saveProblem !== null && <SettingAlert problem={saveProblem} />}
    </SettingsGroup>
  )
}
