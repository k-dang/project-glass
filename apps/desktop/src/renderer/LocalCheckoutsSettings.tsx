import { useAtom, useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { isLocalFolder, type LocalCheckout, repositoryKey } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { useId, useState } from "react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ProblemAlert } from "./ProblemAlert"
import { settledProblem } from "./problems"
import { SettingsSection } from "./SettingsSection"
import { localCheckoutsAtom, repositoryName, setSetupCommandAtom } from "./threadsArea"

export function LocalCheckoutsSettings() {
  const result = useAtomValue(localCheckoutsAtom)
  const reload = useAtomRefresh(localCheckoutsAtom)
  const [saved, save] = useAtom(setSetupCommandAtom)
  const listed = Option.getOrNull(AsyncResult.value(result))
  const checkouts = listed?.filter(({ repository }) => !isLocalFolder(repository)) ?? null
  const loadProblem = settledProblem(result)
  const saveProblem = settledProblem(saved)

  return (
    <SettingsSection
      title="Local checkouts"
      description="Glass runs the setup command in each new worktree before the agent starts."
    >
      {loadProblem !== null && (
        <ProblemAlert problem={loadProblem} action={{ label: "Try again", run: reload }} />
      )}
      {checkouts === null ? (
        loadProblem === null && <output aria-busy>Loading Local checkouts…</output>
      ) : checkouts.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No Local checkouts yet. You link one when you start a Thread on this device.
        </p>
      ) : (
        <div className="flex flex-col gap-5">
          {checkouts.map((checkout) => (
            <CheckoutRow
              key={repositoryKey(checkout.repository)}
              checkout={checkout}
              onChange={(command) => save({ repository: checkout.repository, command })}
            />
          ))}
        </div>
      )}
      {saveProblem !== null && <ProblemAlert problem={saveProblem} />}
    </SettingsSection>
  )
}

function CheckoutRow(props: {
  checkout: LocalCheckout
  onChange: (command: string | null) => void
}) {
  const { repository, path, setupCommand } = props.checkout
  const id = useId()
  const [draft, setDraft] = useState<string | null>(null)

  const commit = () => {
    if (draft === null) return

    const trimmed = draft.trim()
    const command = trimmed === "" ? null : trimmed
    setDraft(null)

    if (command !== setupCommand) props.onChange(command)
  }

  return (
    <div className="flex flex-col gap-2 border-t border-dashed pt-5 first:border-t-0 first:pt-0">
      <Label htmlFor={id}>{repositoryName(repository)}</Label>
      <p id={`${id}-path`} className="font-mono text-xs break-all text-muted-foreground">
        {path}
      </p>
      <Input
        id={id}
        value={draft ?? setupCommand ?? ""}
        placeholder="No setup command"
        aria-describedby={`${id}-path`}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit()
        }}
        className="font-mono text-xs md:text-xs"
      />
    </div>
  )
}
