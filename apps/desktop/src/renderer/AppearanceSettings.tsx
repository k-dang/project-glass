import { useAtom } from "@effect/atom-react"
import { ColorSchemePreference, Theme } from "@glass/contracts"
import { cn } from "cn"
import type { ReactNode } from "react"
import { railResourceUsageAtom } from "./ResourceUsage"
import { SettingsGroup, SettingsPage } from "./SettingsPage"
import { type SettingId, settings } from "./settingsSections"
import { useSoughtSetting } from "./soughtSetting"
import { SwitchSetting } from "./SwitchSetting"
import { useAppearance } from "./theme"

const colorSchemeLabels = {
  system: "System",
  light: "Light",
  dark: "Dark",
} satisfies Record<ColorSchemePreference, string>

const themeLabels = {
  glass: "Glass",
  charcoal: "Charcoal",
  catppuccin: "Catppuccin",
  linear: "Linear",
  vercel: "Vercel",
} satisfies Record<Theme, string>

const optionCard =
  "flex cursor-pointer flex-col gap-2.5 rounded-lg border bg-background p-2.5 has-checked:border-ring has-checked:ring-1 has-checked:ring-ring has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-ring"

function Option(props: {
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

function OptionGroup(props: { setting: SettingId; className: string; children: ReactNode }) {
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

function RailResourceUsageSetting() {
  const [shown, setShown] = useAtom(railResourceUsageAtom)

  return (
    <SwitchSetting
      setting="resource-usage"
      description="Live readings along the bottom of the window."
      checked={shown}
      onCheckedChange={setShown}
    />
  )
}

export function AppearanceSettings() {
  const { theme, colorScheme, setTheme, setColorScheme } = useAppearance()

  return (
    <SettingsPage section="appearance">
      <SettingsGroup>
        <OptionGroup setting="color-scheme" className="grid-cols-3">
          {ColorSchemePreference.literals.map((value) => (
            <Option
              key={value}
              name="color-scheme"
              label={colorSchemeLabels[value]}
              checked={colorScheme === value}
              onSelect={() => setColorScheme(value)}
            >
              <span className="theme-preview" data-preview={value} aria-hidden>
                <span className="theme-preview-rail" />
                <span className="theme-preview-files">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="theme-preview-code">
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
              </span>
            </Option>
          ))}
        </OptionGroup>
        <OptionGroup setting="theme" className="grid-cols-3 @xl:grid-cols-[repeat(5,1fr)]">
          {Theme.literals.map((value) => (
            <Option
              key={value}
              name="theme"
              label={themeLabels[value]}
              checked={theme === value}
              onSelect={() => setTheme(value)}
            >
              <span className="flex justify-center gap-1 py-1.5" aria-hidden>
                <span className="theme-swatch" data-theme={value} data-scheme="light" />
                <span className="theme-swatch" data-theme={value} data-scheme="dark" />
              </span>
            </Option>
          ))}
        </OptionGroup>
        <RailResourceUsageSetting />
      </SettingsGroup>
    </SettingsPage>
  )
}
