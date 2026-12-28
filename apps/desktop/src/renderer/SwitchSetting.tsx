import { Switch } from "@/components/ui/switch"
import { SettingField } from "./SettingsPage"

export function SwitchSetting(props: {
  label: string
  description: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
}) {
  return (
    <SettingField label={props.label} description={props.description}>
      <Switch
        checked={props.checked}
        disabled={props.disabled === true}
        onCheckedChange={props.onCheckedChange}
      />
    </SettingField>
  )
}
