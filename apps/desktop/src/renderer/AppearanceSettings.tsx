import { useAtom } from "@effect/atom-react"
import { ColorSchemePreference, Theme } from "@glass/contracts"
import { FontSettings } from "./FontSettings"
import { railResourceUsageAtom } from "./ResourceUsage"
import { SettingOption, SettingOptions } from "./SettingOptions"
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
        <SettingOptions setting="color-scheme" className="grid-cols-3">
          {ColorSchemePreference.literals.map((value) => (
            <SettingOption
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
            </SettingOption>
          ))}
        </SettingOptions>
        <SettingOptions setting="theme" className="grid-cols-3 @xl:grid-cols-[repeat(5,1fr)]">
          {Theme.literals.map((value) => (
            <SettingOption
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
            </SettingOption>
          ))}
        </SettingOptions>
        <FontSettings />
        <RailResourceUsageSetting />
      </SettingsGroup>
    </SettingsPage>
  )
}
