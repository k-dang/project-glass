import { FieldControl } from "@ui-sdk/react/field"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { SettingField } from "./SettingsPage"

export interface TextSettingCopy {
  readonly title: string
  readonly description: string
  readonly defaultValue: string
}

export function TextSettingField(props: {
  copy: TextSettingCopy
  value: string
  onChange: (value: string) => void
  onCommit: (value: string) => void
}) {
  const { title, description, defaultValue } = props.copy
  const text = props.value.trim()

  return (
    <div
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) props.onCommit(props.value)
      }}
    >
      <SettingField
        label={title}
        description={description}
        below={
          <FieldControl
            render={<Textarea className="font-mono text-xs leading-relaxed md:text-xs" rows={7} />}
            value={props.value}
            aria-invalid={text === "" || undefined}
            onChange={(event) => props.onChange(event.currentTarget.value)}
          />
        }
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={text === defaultValue}
          onClick={() => {
            props.onChange(defaultValue)
            props.onCommit(defaultValue)
          }}
        >
          Restore default
        </Button>
      </SettingField>
    </div>
  )
}
