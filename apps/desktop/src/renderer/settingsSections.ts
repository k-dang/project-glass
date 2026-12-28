import {
  CalendarClock,
  Database,
  FolderGit2,
  type LucideIcon,
  Map as MapIcon,
  Palette,
  Plug,
  ScanSearch,
  Terminal,
} from "lucide-react"

export const settingsGroups = ["Code", "Agents", "Glass"] as const

interface SettingsSection {
  readonly title: string
  readonly group: (typeof settingsGroups)[number]
  readonly icon: LucideIcon
  readonly description: string
  readonly searchTerms: string
}

const sections = {
  repositories: {
    title: "Repositories",
    group: "Code",
    icon: FolderGit2,
    description: "The repositories in your PR lists, and where they live on this device.",
    searchTerms: "github connection identity token followed local checkout setup command worktrees",
  },
  "agent-harnesses": {
    title: "Agent harnesses",
    group: "Agents",
    icon: Terminal,
    description:
      "What Threads can run on this device. Glass never starts one you turn off, and the Global chat needs pi.",
    searchTerms: "claude code codex pi command version upgrade",
  },
  tours: {
    title: "Tours",
    group: "Agents",
    icon: MapIcon,
    description: "When and how Glass writes Tours.",
    searchTerms: "queue engine model effort",
  },
  "agent-reviews": {
    title: "Agent reviews",
    group: "Agents",
    icon: ScanSearch,
    description:
      "When and how Glass runs Agent reviews. Engine and prompt changes apply to the next one.",
    searchTerms: "queue engine model effort review prompt ask",
  },
  schedules: {
    title: "Schedules",
    group: "Agents",
    icon: CalendarClock,
    description:
      "The set times a Thread's agent added for itself, each with a note on what to do then. Ending one cancels it.",
    searchTerms: "repeat cron due",
  },
  "outside-agents": {
    title: "Outside agents",
    group: "Agents",
    icon: Plug,
    description:
      "Agents you approved to use Glass's MCP tools on this computer. Disconnecting one signs it out.",
    searchTerms: "mcp address connect disconnect",
  },
  appearance: {
    title: "Appearance",
    group: "Glass",
    icon: Palette,
    description: "How Glass looks, including code and diffs.",
    searchTerms: "color scheme theme light dark cpu memory",
  },
  storage: {
    title: "Storage",
    group: "Glass",
    icon: Database,
    description: "What Glass's database takes up on this computer.",
    searchTerms: "disk space size",
  },
} satisfies Record<string, SettingsSection>

export type SettingsSectionId = keyof typeof sections

export const settingsSections: Record<SettingsSectionId, SettingsSection> = sections

export const isSettingsSection = (id: string): id is SettingsSectionId =>
  Object.hasOwn(settingsSections, id)
