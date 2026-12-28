import { AgentHarness, type EngineSettings, localPlace } from "@glass/contracts"
import { useAtomValue } from "@effect/atom-react"
import { Option, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { useId } from "react"
import { ModelPicker } from "./ModelPicker"
import { SettingRow } from "./SettingsPage"
import { type SettingId, settings } from "./settingsSections"
import { harnessStatusesAtom, placeKey } from "./threadsArea"

const localKey = placeKey(localPlace)

export function EnginePicker(props: {
  setting: SettingId
  description: string
  value: EngineSettings
  onChange: (value: EngineSettings) => void
}) {
  const id = useId()
  const { harness, model, effort } = props.value
  const statuses = AsyncResult.value(useAtomValue(harnessStatusesAtom(localKey)))

  const options = AgentHarness.literals.filter(
    (offered) =>
      offered === harness || !Predicate.isTagged(Option.getOrUndefined(statuses)?.[offered], "Off"),
  )

  return (
    <SettingRow setting={props.setting} description={props.description} descriptionId={id} wide>
      <fieldset
        aria-label={settings[props.setting].label}
        aria-describedby={id}
        className="flex w-fit max-w-full items-center gap-1 rounded-lg border bg-background p-1"
      >
        <ModelPicker
          harness={harness}
          placeKey={localKey}
          model={model}
          effort={effort}
          onChange={(choice) => props.onChange({ harness, ...choice })}
          harnessChoice={{
            options,
            onChange: (chosen) => props.onChange({ harness: chosen, model: null, effort: null }),
          }}
        />
      </fieldset>
    </SettingRow>
  )
}
