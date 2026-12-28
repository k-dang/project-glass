import { useId } from "react"
import { Switch } from "@/components/ui/switch"
import { SettingRow } from "./SettingsPage"

export function SwitchSetting(props: {
  label: string
  description: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
}) {
  const id = useId()

  return (
    <SettingRow label={props.label} description={props.description} controlId={id}>
      <Switch
        id={id}
        checked={props.checked}
        disabled={props.disabled === true}
        onCheckedChange={props.onCheckedChange}
        aria-describedby={`${id}-description`}
      />
    </SettingRow>
  )
}
