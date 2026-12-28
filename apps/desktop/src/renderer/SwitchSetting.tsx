import { Switch } from "@/components/ui/switch"
import { SettingField } from "./SettingsPage"
import type { SettingId } from "./settingsSections"

export function SwitchSetting(props: {
  setting: SettingId
  description: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
}) {
  return (
    <SettingField setting={props.setting} description={props.description}>
      <Switch
        checked={props.checked}
        disabled={props.disabled === true}
        onCheckedChange={props.onCheckedChange}
      />
    </SettingField>
  )
}
