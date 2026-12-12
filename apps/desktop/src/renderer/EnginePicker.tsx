import { EngineHarness, type EngineSettings, localPlace } from "@glass/contracts"
import { useAtomValue } from "@effect/atom-react"
import { Option, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { useId } from "react"
import { ModelPicker } from "./ModelPicker"
import { harnessStatusesAtom, placeKey } from "./threadsArea"

const localKey = placeKey(localPlace)

export function EnginePicker(props: {
  legend: string
  description: string
  value: EngineSettings
  onChange: (value: EngineSettings) => void
}) {
  const id = useId()
  const { harness, model, effort } = props.value
  const statuses = AsyncResult.value(useAtomValue(harnessStatusesAtom(localKey)))

  const options = EngineHarness.literals.filter(
    (offered) =>
      offered === harness || !Predicate.isTagged(Option.getOrUndefined(statuses)?.[offered], "Off"),
  )

  return (
    <fieldset aria-describedby={`${id}-description`} className="flex flex-col gap-3">
      <legend className="mb-1.5 text-sm font-medium">{props.legend}</legend>
      <p id={`${id}-description`} className="text-sm text-muted-foreground">
        {props.description}
      </p>
      <div className="flex w-fit max-w-full items-center gap-1 rounded-lg border bg-card p-1">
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
      </div>
    </fieldset>
  )
}
