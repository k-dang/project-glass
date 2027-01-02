import { CodeFont, TextFont } from "@glass/contracts"
import { cn } from "cn"
import { SettingOption, SettingOptions } from "./SettingOptions"
import { SettingsGroup, SettingsPage } from "./SettingsPage"
import { useAppearance } from "./theme"

interface FontDetails {
  readonly label: string
  readonly sample: string
}

const textFonts = {
  geist: { label: "Geist", sample: "font-(family-name:--font-geist)" },
  inter: { label: "Inter", sample: "font-(family-name:--font-inter)" },
} satisfies Record<TextFont, FontDetails>

const codeFonts = {
  system: { label: "System monospace", sample: "font-(family-name:--font-system-mono)" },
  "geist-mono": { label: "Geist Mono", sample: "font-(family-name:--font-geist-mono)" },
  "jetbrains-mono": { label: "JetBrains Mono", sample: "font-(family-name:--font-jetbrains-mono)" },
} satisfies Record<CodeFont, FontDetails>

function Sample(props: { className: string; children: string }) {
  return (
    <span className={cn("py-2 text-center text-base", props.className)} aria-hidden>
      {props.children}
    </span>
  )
}

export function FontSettings() {
  const { textFont, codeFont, setTextFont, setCodeFont } = useAppearance()

  return (
    <SettingsPage section="fonts">
      <SettingsGroup>
        <SettingOptions setting="text-font" className="grid-cols-3">
          {TextFont.literals.map((value) => (
            <SettingOption
              key={value}
              name="text-font"
              label={textFonts[value].label}
              checked={textFont === value}
              onSelect={() => setTextFont(value)}
            >
              <Sample className={textFonts[value].sample}>Review 1,204 lines</Sample>
            </SettingOption>
          ))}
        </SettingOptions>
        <SettingOptions setting="code-font" className="grid-cols-3">
          {CodeFont.literals.map((value) => (
            <SettingOption
              key={value}
              name="code-font"
              label={codeFonts[value].label}
              checked={codeFont === value}
              onSelect={() => setCodeFont(value)}
            >
              <Sample className={codeFonts[value].sample}>{"if (a !== 0) {}"}</Sample>
            </SettingOption>
          ))}
        </SettingOptions>
      </SettingsGroup>
    </SettingsPage>
  )
}
