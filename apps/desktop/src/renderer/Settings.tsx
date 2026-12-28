import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandItemText,
  CommandList,
} from "@ui-sdk/react/command"
import { Struct } from "effect"
import { Search } from "lucide-react"
import { type ComponentType, useState } from "react"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { AgentReviewSettings, TourSettings } from "./AgentSettings"
import { AppearanceSettings } from "./AppearanceSettings"
import { everyWord } from "./everyWord"
import { HarnessSettings } from "./HarnessSettings"
import { harnessOutdatedAtom } from "./harnessVersions"
import { OutsideAgentsSettings } from "./OutsideAgentsSettings"
import { RepositoriesSettings } from "./RepositoriesSettings"
import { SchedulesSettings } from "./SchedulesSettings"
import {
  type Setting,
  settings,
  type SettingsSection,
  settingsGroups,
  type SettingsSectionId,
  settingsSections,
} from "./settingsSections"
import { soughtSettingAtom } from "./soughtSetting"
import { StorageSettings } from "./StorageSettings"

const pages: Record<SettingsSectionId, ComponentType> = {
  repositories: RepositoriesSettings,
  "agent-harnesses": HarnessSettings,
  tours: TourSettings,
  "agent-reviews": AgentReviewSettings,
  schedules: SchedulesSettings,
  "outside-agents": OutsideAgentsSettings,
  appearance: AppearanceSettings,
  storage: StorageSettings,
}

const sectionIds = Struct.keys(settingsSections)

const settingsIn = (section: SettingsSectionId) =>
  Struct.keys(settings).flatMap((setting) => {
    const { section: home, label, searchTerms = "" }: Setting = settings[setting]
    const keywords = [settingsSections[section].title, searchTerms]

    return home === section ? [{ value: setting, section, setting, label, keywords }] : []
  })

const results = sectionIds.flatMap((section) => {
  const { title, searchTerms = "" }: SettingsSection = settingsSections[section]

  return [
    { value: section, section, setting: null, label: title, keywords: [searchTerms] },
    ...settingsIn(section),
  ]
})

export function Settings(props: { section: SettingsSectionId }) {
  const Page = pages[props.section]

  return (
    <>
      <SettingsNav />
      <Page />
    </>
  )
}

function SettingsNav() {
  const [query, setQuery] = useState("")
  const setSought = useAtomSet(soughtSettingAtom)
  const navigate = useNavigate()

  const open = (value: string) => {
    const result = results.find((candidate) => candidate.value === value)

    if (result === undefined) return

    setSought(result.setting)
    void navigate({ to: "/settings/$section", params: { section: result.section } })
  }

  return (
    <Command
      query={query}
      onQueryChange={setQuery}
      onAction={open}
      filter={everyWord}
      className="flex w-54 shrink-0 flex-col border-r"
    >
      <header className="flex h-12 shrink-0 items-center border-b px-4">
        <h1 className="text-base font-semibold">Settings</h1>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2">
        <InputGroup className="shrink-0">
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
          <CommandInput
            render={<InputGroupInput />}
            aria-label="Search settings"
            placeholder="Search"
            spellCheck={false}
          />
        </InputGroup>
        {query.trim() === "" ? <SectionLinks /> : <Results />}
      </div>
    </Command>
  )
}

function SectionLinks() {
  return (
    <nav aria-label="Settings sections" className="flex flex-col gap-3">
      {settingsGroups.map((group) => (
        <div key={group}>
          <p className="px-2.5 py-1 text-xs text-muted-foreground">{group}</p>
          {sectionIds
            .filter((id) => settingsSections[id].group === group)
            .map((id) => (
              <SectionLink key={id} section={id} />
            ))}
        </div>
      ))}
    </nav>
  )
}

function Results() {
  return (
    <div>
      <CommandEmpty className="px-2.5 text-sm text-muted-foreground">
        No settings match.
      </CommandEmpty>
      <CommandList aria-label="Matching settings">
        {results.map(({ value, section, setting, label, keywords }) => {
          const { title, icon: Icon } = settingsSections[section]

          return (
            <CommandItem
              key={value}
              value={value}
              label={label}
              keywords={keywords}
              className="flex cursor-default items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
            >
              <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex min-w-0 flex-col">
                <CommandItemText className="font-medium" />
                {setting !== null && <span className="text-xs text-muted-foreground">{title}</span>}
              </span>
            </CommandItem>
          )
        })}
      </CommandList>
    </div>
  )
}

function SectionLink(props: { section: SettingsSectionId }) {
  const { title, icon: Icon } = settingsSections[props.section]
  const outdated = useAtomValue(harnessOutdatedAtom) && props.section === "agent-harnesses"

  return (
    <Link
      to="/settings/$section"
      params={{ section: props.section }}
      className="flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium text-muted-foreground outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-muted aria-[current=page]:text-foreground"
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="truncate">{title}</span>
      {outdated && (
        <span className="ml-auto size-1.5 shrink-0 rounded-full bg-primary">
          <span className="sr-only">Upgrade available</span>
        </span>
      )}
    </Link>
  )
}
