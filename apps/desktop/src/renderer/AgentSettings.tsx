import { useAtom, useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  defaultReviewPrompt,
  type EngineFeature,
  type EngineSettings,
  ReviewPrompt,
} from "@glass/contracts"
import { Equal, identity, Option, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import type { ReactNode } from "react"
import { autosaveSetting } from "./autosaveSetting"
import { Backend } from "./backend"
import { EnginePicker } from "./EnginePicker"
import { problemOf, settledProblem } from "./problems"
import { QueueWorkSetting } from "./QueueWorkSetting"
import { SettingAlert, SettingLoading, SettingsGroup, SettingsPage } from "./SettingsPage"
import { type TextSettingCopy, TextSettingField } from "./TextSettingField"

const engineAtoms = Atom.family((feature: EngineFeature) =>
  autosaveSetting(
    Backend.use((backend) => backend.GetEngineSettings({ feature })),
    (engineSettings) =>
      Backend.use((backend) => backend.SetEngineSettings({ feature, engineSettings })),
    identity,
  ),
)

const promptAtoms = autosaveSetting(
  Backend.use((backend) => backend.GetReviewPrompt()),
  (prompt) => Backend.use((backend) => backend.SetReviewPrompt({ prompt })),
  (prompt) => prompt.trim(),
)

interface TextSetting {
  readonly atoms: ReturnType<typeof autosaveSetting<string>>
  readonly copy: TextSettingCopy
  readonly isValid: (text: string) => boolean
  readonly invalid: string
}

const reviewPrompt: TextSetting = {
  atoms: promptAtoms,
  isValid: Schema.is(ReviewPrompt),
  invalid: "Write a review prompt. Agent reviews need it to know how you review.",
  copy: {
    title: "Review prompt",
    description:
      "How you review: what to look for and what to skip. Glass wraps it in its own instructions, which fix the answer format.",
    defaultValue: defaultReviewPrompt,
  },
}

function useSetting<A>(atoms: ReturnType<typeof autosaveSetting<A>>, saved: A) {
  const [draft, setDraft] = useAtom(atoms.draft)
  const save = useAtomValue(atoms.save)
  const commit = useAtomSet(atoms.commit)
  const value = draft ?? saved

  return {
    value,
    changed: !Equal.equals(atoms.normalize(value), saved),
    change: setDraft,
    commit,
    save,
  }
}

function SettingLoader<A>(props: {
  atoms: ReturnType<typeof autosaveSetting<A>>
  label: string
  children: (saved: A) => ReactNode
}) {
  const saved = useAtomValue(props.atoms.saved)
  const retry = useAtomRefresh(props.atoms.saved)

  const value = AsyncResult.value(saved)

  if (Option.isSome(value)) return props.children(value.value)

  return AsyncResult.isFailure(saved) ? (
    <SettingAlert problem={problemOf(saved.cause)} action={{ label: "Retry", run: retry }} />
  ) : (
    <SettingLoading>Loading {props.label}…</SettingLoading>
  )
}

export function TourSettings() {
  return (
    <SettingsPage section="tours">
      <SettingsGroup>
        <QueueWorkSetting feature="tours" />
        <EngineSetting feature="tours" />
      </SettingsGroup>
    </SettingsPage>
  )
}

export function AgentReviewSettings() {
  return (
    <SettingsPage section="agent-reviews">
      <SettingsGroup>
        <QueueWorkSetting feature="agentReviews" />
        <EngineSetting feature="agentReviews" />
        <SettingLoader atoms={promptAtoms} label="review prompt">
          {(saved) => <TextSettingEditor setting={reviewPrompt} saved={saved} />}
        </SettingLoader>
      </SettingsGroup>
    </SettingsPage>
  )
}

function EngineSetting(props: { feature: EngineFeature }) {
  return (
    <SettingLoader atoms={engineAtoms(props.feature)} label="engine settings">
      {(saved) => <EngineEditor feature={props.feature} saved={saved} />}
    </SettingLoader>
  )
}

function EngineEditor(props: { feature: EngineFeature; saved: EngineSettings }) {
  const setting = useSetting(engineAtoms(props.feature), props.saved)

  return (
    <div aria-busy={setting.save.waiting}>
      <EnginePicker
        label={props.feature === "tours" ? "Tour engine" : "Agent review engine"}
        description={
          props.feature === "tours"
            ? "Writes Queue Tours and the Tours you start from a PR."
            : "Runs every Agent review and answers Ask."
        }
        value={setting.value}
        onChange={setting.commit}
      />
      <SettingProblems
        setting={setting}
        invalid={null}
        retry={() => setting.commit(setting.value)}
      />
    </div>
  )
}

function TextSettingEditor(props: { setting: TextSetting; saved: string }) {
  const { atoms, copy, isValid, invalid } = props.setting
  const setting = useSetting(atoms, props.saved)

  const commit = (value: string) => {
    if (isValid(value.trim())) setting.commit(value)
  }

  return (
    <div aria-busy={setting.save.waiting}>
      <TextSettingField
        copy={copy}
        value={setting.value}
        onChange={setting.change}
        onCommit={commit}
      />
      <SettingProblems
        setting={setting}
        invalid={isValid(setting.value.trim()) ? null : invalid}
        retry={() => commit(setting.value)}
      />
    </div>
  )
}

function SettingProblems<A>(props: {
  setting: ReturnType<typeof useSetting<A>>
  invalid: string | null
  retry: () => void
}) {
  const save = props.setting.save

  const problem = props.setting.changed ? settledProblem(save) : null

  return (
    <>
      {props.invalid && <p className="pb-3.5 text-sm text-muted-foreground">{props.invalid}</p>}
      {problem && <SettingAlert problem={problem} action={{ label: "Retry", run: props.retry }} />}
    </>
  )
}
