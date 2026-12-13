import { EngineHarness, type EngineSettings, localPlace } from "@glass/contracts"
import { Schema } from "effect"
import { useId } from "react"
import { ModelPicker } from "./ModelPicker"
import { placeKey } from "./threadsArea"

const isEngineHarness = Schema.is(EngineHarness)

export function EnginePicker(props: {
  legend: string
  description: string
  value: EngineSettings
  onChange: (value: EngineSettings) => void
}) {
  const id = useId()
  const { harness, model, effort } = props.value

  return (
    <fieldset aria-describedby={`${id}-description`} className="flex flex-col gap-3">
      <legend className="mb-1.5 text-sm font-medium">{props.legend}</legend>
      <p id={`${id}-description`} className="text-sm text-muted-foreground">
        {props.description}
      </p>
      <div className="flex w-fit max-w-full items-center gap-1 rounded-lg border bg-card p-1">
        <ModelPicker
          harness={harness}
          placeKey={placeKey(localPlace)}
          model={model}
          effort={effort}
          onChange={(choice) => props.onChange({ harness, ...choice })}
          harnessChoice={{
            options: EngineHarness.literals,
            onChange: (chosen) => {
              if (isEngineHarness(chosen))
                props.onChange({ harness: chosen, model: null, effort: null })
            },
          }}
        />
      </div>
    </fieldset>
  )
}
