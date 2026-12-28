import { useAtomValue } from "@effect/atom-react"
import { Link } from "@tanstack/react-router"
import { Search } from "lucide-react"
import { type ComponentType, useState } from "react"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { AgentReviewSettings, TourSettings } from "./AgentSettings"
import { AppearanceSettings } from "./AppearanceSettings"
import { HarnessSettings } from "./HarnessSettings"
import { harnessOutdatedAtom } from "./harnessVersions"
import { OutsideAgentsSettings } from "./OutsideAgentsSettings"
import { RepositoriesSettings } from "./RepositoriesSettings"
import { SchedulesSettings } from "./SchedulesSettings"
import {
  isSettingsSection,
  settingsGroups,
  type SettingsSectionId,
  settingsSections,
} from "./settingsSections"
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

const sectionIds = Object.keys(settingsSections).filter(isSettingsSection)

const sectionsMatching = (query: string) => {
  const wanted = query.trim().toLowerCase()

  return sectionIds.filter((id) => {
    const { title, searchTerms } = settingsSections[id]

    return `${title} ${searchTerms}`.toLowerCase().includes(wanted)
  })
}

export function Settings(props: { section: SettingsSectionId }) {
  const Page = pages[props.section]

  return (
    <div className="flex min-h-0 flex-1">
      <SettingsNav />
      <Page />
    </div>
  )
}

function SettingsNav() {
  const [query, setQuery] = useState("")
  const matching = sectionsMatching(query)

  return (
    <div className="flex w-54 shrink-0 flex-col border-r">
      <header className="flex h-12 shrink-0 items-center border-b px-4">
        <h1 className="text-base font-semibold">Settings</h1>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2">
        <InputGroup className="shrink-0">
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search settings"
            placeholder="Search"
            value={query}
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
        </InputGroup>
        <nav aria-label="Settings sections" className="flex flex-col gap-3">
          {settingsGroups.map((group) => {
            const ids = matching.filter((id) => settingsSections[id].group === group)

            return (
              ids.length > 0 && (
                <div key={group}>
                  <p className="px-2.5 py-1 text-xs text-muted-foreground">{group}</p>
                  {ids.map((id) => (
                    <SectionLink key={id} section={id} />
                  ))}
                </div>
              )
            )
          })}
        </nav>
        {matching.length === 0 && (
          <p className="px-2.5 text-sm text-muted-foreground">No settings match.</p>
        )}
      </div>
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
