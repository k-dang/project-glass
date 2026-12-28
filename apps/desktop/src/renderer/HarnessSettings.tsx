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
import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { Backend, backendRuntime } from "./backend"
import { ProblemAlert } from "./ProblemAlert"
import { settledProblem } from "./problems"
import { SettingsSection } from "./SettingsSection"
import { harnessVersionsAtom, upgradeHarnessAtom } from "./harnessVersions"
import { harnessStatusesAtom, placeKey, refreshHarnessesAtom } from "./threadsArea"

const settingsAtom = Atom.optimistic(
  backendRuntime.atom(Backend.use((backend) => backend.GetHarnessSettings())),
).pipe(Atom.keepAlive)

const saveAtom = settingsAtom.pipe(
  Atom.optimisticFn({
    reducer: (_current, next: Settings) => AsyncResult.success(next),
    fn: backendRuntime.fn((harnesses: Settings) =>
      Backend.use((backend) => backend.SetHarnessSettings({ harnesses })),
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
    <SettingsSection
      title="Agent harnesses"
      description="The Agent harnesses Threads can run on this device. Glass never starts one you turn off, and the Global chat needs pi."
    >
      {loadProblem !== null && (
        <ProblemAlert problem={loadProblem} action={{ label: "Try again", run: reload }} />
      )}
      {settings === null ? (
        loadProblem === null && <output aria-busy>Loading Agent harnesses…</output>
      ) : (
        <div className="flex flex-col gap-5">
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
        </div>
      )}
      {saveProblem !== null && <ProblemAlert problem={saveProblem} />}
      {watchFailed && (
        <ProblemAlert problem={watchProblem} action={{ label: "Try again", run: reloadStatuses }} />
      )}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => refresh({ harnesses: AgentHarness.literals, placeKey: localKey })}
        >
          <RefreshCw aria-hidden />
          Check again
        </Button>
      </div>
    </SettingsSection>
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
  const [draft, setDraft] = useState<string | null>(null)
  const command = draft ?? props.setting.command

  const commit = () => {
    const chosen = command.trim()

    if (chosen === "") return

    setDraft(null)

    if (chosen !== props.setting.command) props.onChange({ ...props.setting, command: chosen })
  }

  return (
    <div className="flex flex-col gap-3 border-t border-dashed pt-5 first:border-t-0 first:pt-0">
      <div className="flex items-start gap-3">
        <Switch
          id={id}
          checked={props.setting.enabled}
          onCheckedChange={(enabled) => props.onChange({ ...props.setting, enabled })}
          aria-describedby={`${id}-status`}
          className="-mt-0.5"
        />
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={id} className="flex items-center gap-1.5">
            <AgentHarnessIcon harness={props.harness} />
            {name}
          </Label>
          <HarnessStatusLine id={`${id}-status`} status={props.status} />
          {props.version && <HarnessVersionLine harness={props.harness} version={props.version} />}
        </div>
      </div>
      <div className="flex items-center gap-3 pl-11">
        <Label htmlFor={`${id}-command`} className="shrink-0 font-normal text-muted-foreground">
          Command
        </Label>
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
          className="max-w-sm font-mono text-xs md:text-xs"
        />
      </div>
    </div>
  )
}

function HarnessStatusLine(props: { id: string; status: HarnessStatus | undefined }) {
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
    <p
      id={props.id}
      aria-busy={shown === checking}
      className={cn("text-sm", shown.problem ? "text-destructive" : "text-muted-foreground")}
    >
      {shown.text}
    </p>
  )
}

function HarnessVersionLine(props: { harness: AgentHarness; version: HarnessVersion }) {
  const start = useAtomSet(upgradeHarnessAtom)
  const { installed, latest, upgrade } = props.version
  const { name } = harnessDefinitions[props.harness]

  if (installed === null && Predicate.isTagged(upgrade, "Idle")) return null

  const upgrading = Predicate.isTagged(upgrade, "Upgrading")

  if (installed !== null && !upgrading && !isOutdated(props.version))
    return <p className="text-sm text-muted-foreground">Version {installed}</p>

  return (
    <>
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        {installed !== null && `Version ${installed}`}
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
      </div>
      {Predicate.isTagged(upgrade, "Failed") && (
        <p role="alert" className="text-sm text-destructive">
          {name} didn't upgrade: {upgrade.problem}
        </p>
      )}
    </>
  )
}
