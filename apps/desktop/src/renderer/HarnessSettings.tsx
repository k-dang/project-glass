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
import { Effect, Match, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { RefreshCw } from "lucide-react"
import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { Backend, backendRuntime } from "./backend"
import { ProblemAlert } from "./ProblemAlert"
import { settledProblem } from "./problems"
import { noteSaved } from "./savedSetting"
import { SettingLoading, SettingRow, SettingsGroup, SettingsPage } from "./SettingsPage"
import { harnessVersionsAtom, upgradeHarnessAtom } from "./harnessVersions"
import { harnessStatusesAtom, placeKey, refreshHarnessesAtom } from "./threadsArea"

const settingsAtom = Atom.optimistic(
  backendRuntime.atom(Backend.use((backend) => backend.GetHarnessSettings())),
).pipe(Atom.keepAlive)

const saveAtom = settingsAtom.pipe(
  Atom.optimisticFn({
    reducer: (_current, next: Settings) => AsyncResult.success(next),
    fn: backendRuntime.fn((harnesses: Settings, get) =>
      Backend.use((backend) => backend.SetHarnessSettings({ harnesses })).pipe(
        Effect.tap(() => noteSaved(get)),
      ),
    ),
  }),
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
      {settings === null ? (
        loadProblem === null && <SettingLoading>Loading Agent harnesses…</SettingLoading>
      ) : (
        <>
          {AgentHarness.literals.map((harness) => (
            <HarnessRow
              key={harness}
              harness={harness}
              setting={settings[harness]}
              status={Option.getOrUndefined(statuses)?.[harness]}
              version={versions?.[harness]}
              onChange={(setting) => save({ ...settings, [harness]: setting })}
            />
          ))}
        </>
      )}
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
  const id = useId()
  const { name } = harnessDefinitions[props.harness]
  const installed = props.version?.installed ?? null
  const failure = props.version && canUpgrade(props.version) ? failureOf(props.version) : null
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
      <div>
        <SettingRow
          controlId={id}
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
        >
          {props.version && <UpgradeButton harness={props.harness} version={props.version} />}
          <Switch
            id={id}
            checked={props.setting.enabled}
            onCheckedChange={(enabled) => props.onChange({ ...props.setting, enabled })}
            aria-describedby={`${id}-description`}
          />
        </SettingRow>
        {failure !== null && (
          <p role="alert" className="pb-3.5 text-sm text-destructive">
            {name} didn't upgrade: {failure}
          </p>
        )}
      </div>
      <SettingRow label="Command" controlId={`${id}-command`} wide>
        <Input
          id={`${id}-command`}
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
      </SettingRow>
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

const failureOf = ({ upgrade }: HarnessVersion) =>
  Predicate.isTagged(upgrade, "Failed") ? upgrade.problem : null

function UpgradeButton(props: { harness: AgentHarness; version: HarnessVersion }) {
  const start = useAtomSet(upgradeHarnessAtom)
  const { latest, upgrade } = props.version
  const { name } = harnessDefinitions[props.harness]
  const upgrading = Predicate.isTagged(upgrade, "Upgrading")

  if (!canUpgrade(props.version)) return null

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
