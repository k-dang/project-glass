import { useAtom, useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  defaultReviewPrompt,
  type EngineFeature,
  type EngineSettings,
  ReviewPrompt,
} from "@glass/contracts"
import { FieldControl } from "@ui-sdk/react/field"
import { Equal, identity, Option, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { autosaveSetting } from "./autosaveSetting"
import { Backend } from "./backend"
import { EnginePicker } from "./EnginePicker"
import { problemOf, settledProblem } from "./problems"
import { ReviewQueueWorkSetting } from "./ReviewQueueWorkSetting"
import {
  SettingAlert,
  SettingField,
  SettingLoading,
  SettingsGroup,
  SettingsPage,
} from "./SettingsPage"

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
        <ReviewQueueWorkSetting feature="tours" />
        <EngineSetting feature="tours" />
      </SettingsGroup>
    </SettingsPage>
  )
}

export function AgentReviewSettings() {
  return (
    <SettingsPage section="agent-reviews">
      <SettingsGroup>
        <ReviewQueueWorkSetting feature="agentReviews" />
        <EngineSetting feature="agentReviews" />
        <SettingLoader atoms={promptAtoms} label="review prompt">
          {(saved) => <ReviewPromptEditor saved={saved} />}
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
        setting={props.feature === "tours" ? "tour-engine" : "agent-review-engine"}
        description={
          props.feature === "tours"
            ? "Writes Review queue Tours and the Tours you start from a PR."
            : "Runs every Agent review and answers Ask."
        }
        value={setting.value}
        onChange={setting.commit}
      />
      <SaveProblem setting={setting} retry={() => setting.commit(setting.value)} />
    </div>
  )
}

const isReviewPrompt = Schema.is(ReviewPrompt)

function ReviewPromptEditor(props: { saved: string }) {
  const setting = useSetting(promptAtoms, props.saved)
  const text = setting.value.trim()
  const valid = isReviewPrompt(text)

  const commit = () => {
    if (valid) setting.commit(setting.value)
  }

  return (
    <div
      aria-busy={setting.save.waiting}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) commit()
      }}
    >
      <SettingField
        setting="review-prompt"
        description="How you review: what to look for and what to skip. Glass wraps it in its own instructions, which fix the answer format."
        below={
          <>
            <FieldControl
              render={
                <Textarea className="font-mono text-xs leading-relaxed md:text-xs" rows={7} />
              }
              value={setting.value}
              aria-invalid={!valid || undefined}
              onChange={(event) => setting.change(event.currentTarget.value)}
            />
            {!valid && (
              <p className="text-sm text-muted-foreground">
                Write a review prompt. Agent reviews need it to know how you review.
              </p>
            )}
          </>
        }
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={text === defaultReviewPrompt}
          onClick={() => {
            setting.change(defaultReviewPrompt)
            setting.commit(defaultReviewPrompt)
          }}
        >
          Restore default
        </Button>
      </SettingField>
      <SaveProblem setting={setting} retry={commit} />
    </div>
  )
}

function SaveProblem<A>(props: { setting: ReturnType<typeof useSetting<A>>; retry: () => void }) {
  const problem = props.setting.changed ? settledProblem(props.setting.save) : null

  return problem && <SettingAlert problem={problem} action={{ label: "Retry", run: props.retry }} />
}
