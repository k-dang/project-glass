import { useId } from "react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { SettingRow } from "./SettingsPage"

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
  const id = useId()
  const { title, description, defaultValue } = props.copy
  const text = props.value.trim()

  return (
    <div
      className="pb-3.5"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) props.onCommit(props.value)
      }}
    >
      <SettingRow label={title} description={description} controlId={id}>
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
      </SettingRow>
      <Textarea
        id={id}
        value={props.value}
        rows={7}
        aria-describedby={`${id}-description`}
        aria-invalid={text === "" || undefined}
        onChange={(event) => props.onChange(event.target.value)}
        className="font-mono text-xs leading-relaxed md:text-xs"
      />
    </div>
  )
}
