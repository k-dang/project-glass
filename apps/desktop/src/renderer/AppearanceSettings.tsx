import { useAtom } from "@effect/atom-react"
import { ColorSchemePreference, Theme } from "@glass/contracts"
import type { ReactNode } from "react"
import { railResourceUsageAtom } from "./ResourceUsage"
import { SettingsGroup, SettingsPage } from "./SettingsPage"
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

function RailResourceUsageSetting() {
  const [shown, setShown] = useAtom(railResourceUsageAtom)

  return (
    <SwitchSetting
      label="Show CPU and memory"
      description="Live readings at the bottom of the rail."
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
        <fieldset className="grid grid-cols-3 gap-2.5 py-3.5">
          <legend className="float-left col-span-full text-sm font-medium">Color scheme</legend>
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
        </fieldset>
        <fieldset className="grid grid-cols-3 gap-2.5 py-3.5 @lg:grid-cols-5">
          <legend className="float-left col-span-full text-sm font-medium">Theme</legend>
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
        </fieldset>
        <RailResourceUsageSetting />
      </SettingsGroup>
    </SettingsPage>
  )
}
