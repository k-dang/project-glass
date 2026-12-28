import { useAtom, useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  AgentHarness,
  harnessDefinitions,
  type HarnessSetting,
  type HarnessSettings as Settings,
  type HarnessStatus,
  type HarnessVersion,
  isOutdated,
  localPlace,
} from "@glass/contracts"
import { cn } from "cn"
import { Match, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { RefreshCw } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { Backend, backendRuntime } from "./backend"
import { ProblemAlert } from "./ProblemAlert"
import { settledProblem } from "./problems"
import { savingFn } from "./savedSetting"
import { SettingField, SettingLoading, SettingsGroup, SettingsPage } from "./SettingsPage"
import { harnessVersionsAtom, upgradeHarnessAtom } from "./harnessVersions"
import { harnessStatusesAtom, placeKey, refreshHarnessesAtom } from "./threadsArea"

const settingsAtom = Atom.optimistic(
  backendRuntime.atom(Backend.use((backend) => backend.GetHarnessSettings())),
).pipe(Atom.keepAlive)

const saveAtom = settingsAtom.pipe(
  Atom.optimisticFn({
    reducer: (_current, next: Settings) => AsyncResult.success(next),
    fn: savingFn((harnesses: Settings) =>
      Backend.use((backend) => backend.SetHarnessSettings({ harnesses })),
    ),
  }),
  Atom.keepAlive,
)

const localKey = placeKey(localPlace)

const checking = { text: "Checking…", problem: false }

const watchProblem = {
  title: "Glass couldn't check the Agent harnesses",
  detail: "Their status below may be out of date.",
}

export function HarnessSettings() {
  const result = useAtomValue(settingsAtom)
  const [saved, save] = useAtom(saveAtom)
  const reload = useAtomRefresh(settingsAtom)
  const refresh = useAtomSet(refreshHarnessesAtom)
  const watched = useAtomValue(harnessStatusesAtom(localKey))
  const reloadStatuses = useAtomRefresh(harnessStatusesAtom(localKey))
  const statuses = AsyncResult.value(watched)
  const versions = Option.getOrUndefined(AsyncResult.value(useAtomValue(harnessVersionsAtom)))
  const watchFailed = AsyncResult.isFailure(watched) && !watched.waiting
  const settings = Option.getOrNull(AsyncResult.value(result))
  const loadProblem = settledProblem(result)
  const saveProblem = settledProblem(saved)

  return (
    <SettingsPage
      section="agent-harnesses"
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => refresh({ harnesses: AgentHarness.literals, placeKey: localKey })}
        >
          <RefreshCw aria-hidden />
          Check again
        </Button>
      }
    >
      {loadProblem !== null && (
        <ProblemAlert problem={loadProblem} action={{ label: "Try again", run: reload }} />
      )}
      {settings === null
        ? loadProblem === null && <SettingLoading>Loading Agent harnesses…</SettingLoading>
        : AgentHarness.literals.map((harness) => (
            <HarnessRow
              key={harness}
              harness={harness}
              setting={settings[harness]}
              status={Option.getOrUndefined(statuses)?.[harness]}
              version={versions?.[harness]}
              onChange={(setting) => save({ ...settings, [harness]: setting })}
            />
          ))}
      {saveProblem !== null && <ProblemAlert problem={saveProblem} />}
      {watchFailed && (
        <ProblemAlert problem={watchProblem} action={{ label: "Try again", run: reloadStatuses }} />
      )}
    </SettingsPage>
  )
}

function HarnessRow(props: {
  harness: AgentHarness
  setting: HarnessSetting
  status: HarnessStatus | undefined
  version: HarnessVersion | undefined
  onChange: (setting: HarnessSetting) => void
}) {
  const { name } = harnessDefinitions[props.harness]
  const installed = props.version?.installed ?? null
  const upgradable = props.version && canUpgrade(props.version) ? props.version : null
  const [draft, setDraft] = useState<string | null>(null)
  const command = draft ?? props.setting.command

  const commit = () => {
    const chosen = command.trim()

    if (chosen === "") return

    setDraft(null)

    if (chosen !== props.setting.command) props.onChange({ ...props.setting, command: chosen })
  }

  return (
    <SettingsGroup>
      <SettingField
        setting={props.harness}
        label={
          <>
            <AgentHarnessIcon harness={props.harness} className="size-4" />
            {name}
          </>
        }
        description={
          <span className="flex flex-wrap gap-x-1.5">
            <HarnessStatusLine status={props.status} />
            {installed !== null && <span>Version {installed}</span>}
          </span>
        }
        below={
          upgradable !== null &&
          Predicate.isTagged(upgradable.upgrade, "Failed") && (
            <p role="alert" className="text-sm text-destructive">
              {name} didn't upgrade: {upgradable.upgrade.problem}
            </p>
          )
        }
      >
        {upgradable !== null && <UpgradeButton harness={props.harness} version={upgradable} />}
        <Switch
          checked={props.setting.enabled}
          onCheckedChange={(enabled) => props.onChange({ ...props.setting, enabled })}
        />
      </SettingField>
      <SettingField label="Command" wide>
        <Input
          value={command}
          spellCheck={false}
          aria-invalid={command.trim() === "" || undefined}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit()
          }}
          className="font-mono text-xs md:text-xs"
        />
      </SettingField>
    </SettingsGroup>
  )
}

function HarnessStatusLine(props: { status: HarnessStatus | undefined }) {
  const shown =
    props.status === undefined
      ? checking
      : Match.value(props.status).pipe(
          Match.tagsExhaustive({
            Checking: () => checking,
            Usable: ({ models }) => ({
              text: `Ready, with ${models.models.length === 1 ? "1 model" : `${models.models.length} models`}.`,
              problem: false,
            }),
            Unusable: ({ problem }) => ({ text: problem, problem: true }),
            Off: () => ({ text: "Off. Threads can't use it on this device.", problem: false }),
          }),
        )

  return (
    <span aria-busy={shown === checking} className={cn(shown.problem && "text-destructive")}>
      {shown.text}
    </span>
  )
}

const canUpgrade = (version: HarnessVersion) =>
  Predicate.isTagged(version.upgrade, "Upgrading") ||
  isOutdated(version) ||
  (version.installed === null && Predicate.isTagged(version.upgrade, "Failed"))

function UpgradeButton(props: { harness: AgentHarness; version: HarnessVersion }) {
  const start = useAtomSet(upgradeHarnessAtom)
  const { latest, upgrade } = props.version
  const { name } = harnessDefinitions[props.harness]
  const upgrading = Predicate.isTagged(upgrade, "Upgrading")

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={upgrading}
      aria-label={upgrading ? `Upgrading ${name}` : `Upgrade ${name} to ${latest}`}
      onClick={() => start(props.harness)}
    >
      {upgrading ? "Upgrading…" : `Upgrade to ${latest}`}
    </Button>
  )
}
