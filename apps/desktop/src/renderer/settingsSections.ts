import { harnessDefinitions } from "@glass/contracts"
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
  Type,
} from "lucide-react"

export const settingsGroups = ["Code", "Agents", "Glass"] as const

export interface SettingsSection {
  readonly title: string
  readonly group: (typeof settingsGroups)[number]
  readonly icon: LucideIcon
  readonly description: string
  readonly searchTerms?: string
}

export const settingsSections = {
  repositories: {
    title: "Repositories",
    group: "Code",
    icon: FolderGit2,
    description: "The repositories in your PR lists, and where they live on this device.",
  },
  "agent-harnesses": {
    title: "Agent harnesses",
    group: "Agents",
    icon: Terminal,
    description:
      "What Threads can run on this device. Glass never starts one you turn off, and the Global chat needs pi.",
  },
  tours: {
    title: "Tours",
    group: "Agents",
    icon: MapIcon,
    description: "When and how Glass writes Tours.",
  },
  "agent-reviews": {
    title: "Agent reviews",
    group: "Agents",
    icon: ScanSearch,
    description:
      "When and how Glass runs Agent reviews. Engine and prompt changes apply to the next one.",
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
    searchTerms: "mcp connected disconnect",
  },
  appearance: {
    title: "Appearance",
    group: "Glass",
    icon: Palette,
    description: "How Glass looks, including code and diffs.",
  },
  fonts: {
    title: "Fonts",
    group: "Glass",
    icon: Type,
    description: "The fonts Glass uses in every theme.",
    searchTerms: "typeface",
  },
  storage: {
    title: "Storage",
    group: "Glass",
    icon: Database,
    description: "What Glass's database takes up on this computer.",
    searchTerms: "database disk space size",
  },
} satisfies Record<string, SettingsSection>

export type SettingsSectionId = keyof typeof settingsSections

export const isSettingsSection = (id: string): id is SettingsSectionId =>
  Object.hasOwn(settingsSections, id)

export interface Setting {
  readonly section: SettingsSectionId
  readonly label: string
  readonly searchTerms?: string
}

const harness = (id: keyof typeof harnessDefinitions) => ({
  section: "agent-harnesses" as const,
  label: harnessDefinitions[id].name,
  searchTerms: "command version upgrade",
})

export const settings = {
  "github-connection": {
    section: "repositories",
    label: "GitHub connection",
    searchTerms: "identity token",
  },
  "follow-repository": { section: "repositories", label: "Follow a repository" },
  "repository-list": {
    section: "repositories",
    label: "Followed repositories and Local checkouts",
    searchTerms: "unfollow setup command",
  },
  "worktrees-folder": { section: "repositories", label: "Worktrees folder" },
  "claude-code": harness("claude-code"),
  pi: harness("pi"),
  codex: harness("codex"),
  "tour-queue": { section: "tours", label: "Tours for the Queue" },
  "tour-engine": { section: "tours", label: "Tour engine", searchTerms: "model effort" },
  "agent-review-queue": { section: "agent-reviews", label: "Agent reviews for the Queue" },
  "agent-review-engine": {
    section: "agent-reviews",
    label: "Agent review engine",
    searchTerms: "model effort ask",
  },
  "review-prompt": { section: "agent-reviews", label: "Review prompt" },
  "mcp-address": { section: "outside-agents", label: "MCP address" },
  theme: {
    section: "appearance",
    label: "Theme",
    searchTerms: "glass charcoal catppuccin linear vercel",
  },
  "color-scheme": {
    section: "appearance",
    label: "Color scheme",
    searchTerms: "system light dark theme",
  },
  "text-font": { section: "fonts", label: "Text font", searchTerms: "geist inter" },
  "code-font": {
    section: "fonts",
    label: "Code font",
    searchTerms: "diffs system monospace geist mono jetbrains",
  },
  "resource-usage": { section: "appearance", label: "Show CPU and memory" },
} satisfies Record<string, Setting>

export type SettingId = keyof typeof settings
