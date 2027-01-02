import { useAtom, useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type { EngineFeature } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Backend } from "./backend"
import { settledProblem } from "./problems"
import { savedSetting, savingFn } from "./savedSetting"
import { SettingAlert } from "./SettingsPage"
import type { SettingId } from "./settingsSections"
import { SwitchSetting } from "./SwitchSetting"

const enabledAtoms = Atom.family((feature: EngineFeature) =>
  Atom.optimistic(
    savedSetting(Backend.use((backend) => backend.GetReviewQueueWork({ feature }))),
  ).pipe(Atom.keepAlive),
)

const setEnabledAtoms = Atom.family((feature: EngineFeature) =>
  enabledAtoms(feature).pipe(
    Atom.optimisticFn({
      reducer: (_current, enabled: boolean) => AsyncResult.success(enabled),
      fn: savingFn((enabled: boolean) =>
        Backend.use((backend) => backend.SetReviewQueueWork({ feature, enabled })),
      ),
    }),
    Atom.keepAlive,
  ),
)

const copy = {
  tours: {
    setting: "tour-queue",
    description:
      "Automatically write Tours for queued PRs. Turning this off stops any in progress.",
  },
  agentReviews: {
    setting: "agent-review-queue",
    description:
      "Automatically run Agent reviews for queued PRs. Turning this off stops any in progress.",
  },
} satisfies Record<EngineFeature, { setting: SettingId; description: string }>

export function ReviewQueueWorkSetting(props: { feature: EngineFeature }) {
  const { setting, description } = copy[props.feature]
  const enabledAtom = enabledAtoms(props.feature)
  const result = useAtomValue(enabledAtom)
  const [saveResult, setEnabled] = useAtom(setEnabledAtoms(props.feature))
  const reload = useAtomRefresh(enabledAtom)
  const enabled = Option.getOrNull(AsyncResult.value(result))
  const loadProblem = settledProblem(result)
  const saveProblem = settledProblem(saveResult)

  return (
    <>
      <SwitchSetting
        key={enabled === null ? "loading" : "loaded"}
        setting={setting}
        description={description}
        checked={enabled ?? false}
        disabled={enabled === null}
        onCheckedChange={setEnabled}
      />
      {loadProblem !== null && (
        <SettingAlert problem={loadProblem} action={{ label: "Try again", run: reload }} />
      )}
      {saveProblem !== null && <SettingAlert problem={saveProblem} />}
    </>
  )
}
