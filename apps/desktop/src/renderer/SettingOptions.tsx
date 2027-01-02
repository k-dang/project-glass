import { cn } from "cn"
import type { ReactNode } from "react"
import { type SettingId, settings } from "./settingsSections"
import { useSoughtSetting } from "./soughtSetting"

const optionCard =
  "flex cursor-pointer flex-col gap-2.5 rounded-lg border bg-background p-2.5 has-checked:border-ring has-checked:ring-1 has-checked:ring-ring has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-ring"

export function SettingOption(props: {
  name: string
  label: string
  checked: boolean
  onSelect: () => void
  children: ReactNode
}) {
  return (
    <label className={optionCard}>
      {props.children}
      <span className="flex items-center gap-1.5 text-xs font-medium">
        <input
          type="radio"
          name={props.name}
          checked={props.checked}
          onChange={props.onSelect}
          aria-label={props.label}
          className="size-3.5 accent-(--ring)"
        />
        {props.label}
      </span>
    </label>
  )
}

export function SettingOptions(props: {
  setting: SettingId
  className: string
  children: ReactNode
}) {
  const sought = useSoughtSetting<HTMLFieldSetElement>(props.setting)

  return (
    <fieldset className={cn("grid gap-2.5 py-3.5", props.className)} {...sought}>
      <legend className="float-left col-span-full text-sm font-medium">
        {settings[props.setting].label}
      </legend>
      {props.children}
    </fieldset>
  )
}
