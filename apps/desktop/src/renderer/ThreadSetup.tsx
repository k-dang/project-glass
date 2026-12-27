import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type Thread,
  AgentHarness,
  type ThreadPlace,
  asksPermission,
  folderName,
  isLocalFolder,
  type ThreadRepository,
  type ThreadStart,
  turnedOff,
  startingPermissionMode,
  type HarnessStatuses,
  type LocalCheckout,
  type ModelChoice,
  type NewLead,
  type PermissionMode,
  repositoryKey,
  SandboxPlace,
  type SandboxProviderInfo,
  localPlace,
  workplaceOf,
} from "@glass/contracts"
import { Exit, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { FolderGit2, FolderPlus, GitBranch } from "lucide-react"
import { type ReactNode, useCallback, useId, useState } from "react"
import {
  threadsAtom,
  agentModelsAtom,
  harnessStatusesAtom,
  linkCheckoutAtom,
  localCheckoutsAtom,
  newThreadBranchesAtom,
  newThreadDefaultBranchAtom,
  placeNames,
  sandboxProvidersAtom,
  placeIcons,
  placeKey,
  placeOfKey,
  repositoryName,
} from "./threadsArea"
import type { BackendError } from "./backend"
import { chip, ChipSelect, minorChip } from "./chips"
import { repositoriesAtom } from "./FollowedRepositories"
import { ModelPicker } from "./ModelPicker"
import { PermissionModePicker } from "./PermissionModePicker"
import { ProblemAlert } from "./ProblemAlert"
import { type Problem, problemOf, settledProblem } from "./problems"
import { cn } from "cn"
import { Checkbox } from "@/components/ui/checkbox"
import { localStorageBooleanAtom } from "./localStorageBooleanAtom"

const lastLocalSkillsAtom = localStorageBooleanAtom("glass.newConversation.localSkills")

type HarnessChoice = {
  readonly harness: AgentHarness
  readonly permissionMode: PermissionMode | null
} & ModelChoice

interface Choosable {
  readonly repository: ThreadRepository
  readonly title?: string | undefined
}

type Followed = Atom.Type<typeof repositoriesAtom>

interface PlaceOptions {
  readonly place: ThreadPlace
  readonly describe: (repository: ThreadRepository | undefined) => string
  readonly starting: (startsIn: ThreadStart) => string
  readonly choosesFolder: boolean
  readonly harnesses: readonly [AgentHarness, ...Array<AgentHarness>]
}

export interface Setup {
  readonly where: PlaceOptions
  readonly repository: ThreadRepository | undefined
  readonly startsIn: ThreadStart | null
  readonly harness: AgentHarness
  readonly localSkills: boolean
  readonly problem: Problem | null
  readonly input: Omit<NewLead, "name" | "mark"> | null
  readonly pickers: ReactNode
  readonly chips: ReactNode
}

const localOptions: PlaceOptions = {
  place: localPlace,
  describe: (repository) => {
    if (repository === undefined) return "Choose a folder to work in."

    return isLocalFolder(repository)
      ? "The agent works directly in this folder. It isn't a git repository, so Glass can't show or undo changes."
      : "The agent works on a branch of its own."
  },
  starting: (startsIn) =>
    isLocalFolder(startsIn)
      ? `Starting the Thread in ${folderName(startsIn)}…`
      : `Making the Thread's copy of ${repositoryName(startsIn.repository)} from ${startsIn.baseBranch}…`,
  choosesFolder: true,
  harnesses: AgentHarness.literals,
}

const inSandboxOf = ({ id, name, harnesses }: SandboxProviderInfo): PlaceOptions => ({
  place: SandboxPlace.make({ providerId: id }),
  describe: (repository) =>
    repository === undefined
      ? "Follow a repository in Settings to get started."
      : "The agent works on a branch of its own.",
  starting: () => `Starting the Thread in a Sandbox from ${name}…`,
  choosesFolder: false,
  harnesses,
})

const defaultPlace = (
  newest: Thread | undefined,
  providers: ReadonlyArray<SandboxProviderInfo>,
  hasCheckouts: boolean,
): ThreadPlace => {
  const available = (place: ThreadPlace) =>
    Predicate.isTagged(place, "sandbox")
      ? providers.some(({ id }) => id === place.providerId)
      : hasCheckouts

  if (newest !== undefined && available(newest.place)) return newest.place

  const first = providers[0]

  return hasCheckouts || first === undefined
    ? localPlace
    : SandboxPlace.make({ providerId: first.id })
}

const NO_REPOSITORY = "none"

const noDefaultBranch: Atom.Atom<AsyncResult.AsyncResult<string | null, BackendError>> = Atom.make(
  AsyncResult.success(null),
)

const unlistedBranches: Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<string>, BackendError>> =
  Atom.make(AsyncResult.initial())

interface SetupProps {
  readonly repository: string | undefined
  readonly onRepositoryChange: (key: string) => void
  readonly repositoryOptional?: boolean | undefined
  readonly children: (setup: Setup) => ReactNode
}

export function ThreadSetup(props: SetupProps & { resetKey?: number }) {
  const places = AsyncResult.all([
    useAtomValue(localCheckoutsAtom),
    useAtomValue(sandboxProvidersAtom),
  ])

  const threads = useAtomValue(threadsAtom)
  const followed = useAtomValue(repositoriesAtom)

  if (AsyncResult.isInitial(threads) || AsyncResult.isInitial(followed)) return null

  return AsyncResult.builder(places)
    .onInitial(() => null)
    .onFailure((cause) => (
      <div className="p-6">
        <ProblemAlert problem={problemOf(cause)} />
      </div>
    ))
    .onSuccess(([checkouts, providers]) => (
      <ChoosePlace
        {...props}
        checkouts={checkouts}
        providers={providers}
        followed={followed}
        newest={Option.getOrElse(AsyncResult.value(threads), () => []).find(
          (thread) => !thread.forReview && thread.sideChat === null && workplaceOf(thread) !== null,
        )}
      />
    ))
    .render()
}

const useChooseFolder = (onLinked: (key: string) => void) => {
  const linked = useAtomValue(linkCheckoutAtom)
  const link = useAtomSet(linkCheckoutAtom, { mode: "promiseExit" })

  const choose = async () => {
    const path = await window.glass.chooseFolder()

    if (path === null) return

    const exit = await link(path)

    if (Exit.isSuccess(exit)) onLinked(repositoryKey(exit.value.repository))
  }

  return { choose, waiting: linked.waiting, problem: settledProblem(linked) }
}

const offeredHarnesses = (
  declared: ReadonlyArray<AgentHarness>,
  statuses: HarnessStatuses | null,
) =>
  declared.filter((harness) => {
    if (statuses === null) return true

    const status = statuses[harness]

    return status !== undefined && !Predicate.isTagged(status, "Off")
  })

const everyHarnessOff = (
  declared: ReadonlyArray<AgentHarness>,
  statuses: HarnessStatuses | null,
): Problem => ({
  title: "No Agent harness can run here",
  detail: declared
    .flatMap((harness) =>
      Predicate.isTagged(statuses?.[harness], "Off") ? [turnedOff(harness)] : [],
    )
    .join(" "),
})

interface Choices extends SetupProps {
  readonly providers: ReadonlyArray<SandboxProviderInfo>
  readonly where: PlaceOptions
  readonly offered: ReadonlyArray<AgentHarness>
  readonly noHarness: Problem | null
  readonly onPlaceChange: (place: ThreadPlace) => void
  readonly choice: HarnessChoice
  readonly setChoice: (choice: HarnessChoice) => void
  readonly newest: Thread | undefined
  readonly bases: Readonly<Record<string, string>>
  readonly setBase: (context: string, branch: string) => void
}

function ChoosePlace(
  props: SetupProps & {
    resetKey?: number
    checkouts: ReadonlyArray<LocalCheckout>
    providers: ReadonlyArray<SandboxProviderInfo>
    followed: Followed
    newest: Thread | undefined
  },
) {
  const { newest, providers } = props
  const [chosenPlace, setChosenPlace] = useState<ThreadPlace | null>(null)
  const [harnesses, setHarnesses] = useState<Readonly<Record<string, AgentHarness>>>({})
  const [harnessChoices, setHarnessChoices] = useState<Readonly<Record<string, HarnessChoice>>>({})
  const [bases, setBases] = useState<Readonly<Record<string, string>>>({})

  const place =
    chosenPlace ??
    (props.repositoryOptional
      ? localPlace
      : defaultPlace(newest, providers, props.checkouts.length > 0))

  const provider = Predicate.isTagged(place, "sandbox")
    ? providers.find(({ id }) => id === place.providerId)
    : undefined

  const where = provider === undefined ? localOptions : inSandboxOf(provider)

  const placeContext = placeKey(where.place)

  const statuses = Option.getOrNull(
    AsyncResult.value(useAtomValue(harnessStatusesAtom(placeContext))),
  )

  const offered = offeredHarnesses(where.harnesses, statuses)
  const picked = harnesses[placeContext]
  const usual = newest?.harness ?? "claude-code"

  const runs = (offeredHarness: AgentHarness) =>
    !Predicate.isTagged(statuses?.[offeredHarness], "Unusable")

  const fallback =
    offered.includes(usual) && runs(usual)
      ? usual
      : (offered.find(runs) ?? offered[0] ?? where.harnesses[0])

  const harness = picked !== undefined && offered.includes(picked) ? picked : fallback

  const harnessContext = JSON.stringify([placeContext, harness])
  const inherits = newest?.harness === harness && placeKey(newest.place) === placeContext

  const choice: HarnessChoice = harnessChoices[harnessContext] ?? {
    harness,
    model: inherits ? newest.model : null,
    effort: inherits ? newest.effort : null,
    permissionMode: null,
  }

  const choices: Omit<Choices, keyof SetupProps> = {
    providers,
    where,
    offered,
    noHarness: offered.length === 0 ? everyHarnessOff(where.harnesses, statuses) : null,
    onPlaceChange: setChosenPlace,
    choice,
    setChoice: (chosen) => {
      setHarnesses((current) => ({ ...current, [placeContext]: chosen.harness }))

      if (chosen.harness === harness)
        setHarnessChoices((current) => ({ ...current, [harnessContext]: chosen }))
    },
    bases,
    setBase: (context, branch) => setBases((current) => ({ ...current, [context]: branch })),
    newest,
  }

  if (provider !== undefined && AsyncResult.isFailure(props.followed))
    return (
      <div className="p-6">
        <ProblemAlert problem={problemOf(props.followed.cause)} />
      </div>
    )

  const repositories =
    provider === undefined
      ? props.checkouts.map(({ repository, path }) => ({ repository, title: path }))
      : Option.getOrElse(AsyncResult.value(props.followed), () => []).map((repository) => ({
          repository,
        }))

  return (
    <>
      {provider === undefined &&
        props.checkouts
          .filter(({ repository }) => !isLocalFolder(repository))
          .map((linked) => (
            <PrefetchBranches key={repositoryKey(linked.repository)} checkout={linked} />
          ))}
      <Chosen
        key={props.resetKey}
        repository={props.repository}
        onRepositoryChange={props.onRepositoryChange}
        repositoryOptional={props.repositoryOptional}
        {...choices}
        repositories={repositories}
      >
        {props.children}
      </Chosen>
    </>
  )
}

function Chosen(props: Choices & { repositories: ReadonlyArray<Choosable> }) {
  const { where, setChoice, newest } = props
  const folder = useChooseFolder(props.onRepositoryChange)
  const PlaceIcon = placeIcons[where.place._tag]

  const find = (key: string | undefined) =>
    props.repositories.find(({ repository }) => repositoryKey(repository) === key)

  const sandbox = Predicate.isTagged(where.place, "sandbox")
  const optional = props.repositoryOptional === true && !sandbox

  const usual = newest && workplaceOf(newest)

  const selected =
    find(props.repository) ??
    (optional
      ? undefined
      : (find(usual ? repositoryKey(usual) : undefined) ?? props.repositories[0]))

  const repository = selected?.repository
  const branching = repository && !isLocalFolder(repository) ? repository : undefined

  const withoutRepository = optional && repository === undefined

  const key = repository === undefined ? undefined : repositoryKey(repository)
  const branchContext = JSON.stringify([placeKey(where.place), key])
  const [browsed, setBrowsed] = useState<string | null>(null)

  const defaults = useAtomValue(
    branching === undefined
      ? noDefaultBranch
      : newThreadDefaultBranchAtom(placeKey(where.place), branching),
  )

  const chosenBase = props.bases[branchContext]
  const readsBranchList = chosenBase !== undefined || browsed === branchContext

  const branches = useAtomValue(
    branching === undefined || !readsBranchList
      ? unlistedBranches
      : newThreadBranchesAtom(placeKey(where.place), branching),
  )

  const localSkillsId = useId()
  const [sendLocalSkills, setSendLocalSkills] = useAtom(lastLocalSkillsAtom)
  const localSkills = sandbox && sendLocalSkills
  const defaultBranch = AsyncResult.value(defaults)
  const listed = Option.getOrNull(AsyncResult.value(branches))

  const baseBranch = pickBase(chosenBase, listed, Option.getOrNull(defaultBranch))

  const offered = useAtomValue(agentModelsAtom(props.choice.harness, placeKey(where.place)))

  const models = Option.getOrNull(AsyncResult.value(offered))

  const model =
    props.choice.model === null
      ? models?.defaultModel
      : models?.models.find(({ id }) => id === props.choice.model)

  const choice: HarnessChoice =
    models === null
      ? props.choice
      : {
          ...props.choice,
          model: model === undefined ? null : props.choice.model,
          effort: model?.efforts.includes(props.choice.effort ?? "") ? props.choice.effort : null,
        }

  const awaitingModels = models === null && (choice.model !== null || choice.effort !== null)

  const chooseModel = useCallback(
    (picked: ModelChoice) =>
      setChoice({ harness: choice.harness, permissionMode: choice.permissionMode, ...picked }),
    [setChoice, choice.harness, choice.permissionMode],
  )

  const choosePermissionMode = useCallback(
    (chosen: PermissionMode) =>
      setChoice({
        harness: choice.harness,
        model: choice.model,
        effort: choice.effort,
        permissionMode: chosen,
      }),
    [setChoice, choice.harness, choice.model, choice.effort],
  )

  const chooseHarness = (harness: AgentHarness) =>
    setChoice({ harness, model: null, effort: null, permissionMode: null })

  const harnessChoice = { options: props.offered, onChange: chooseHarness }

  const startsIn = startIn(repository, baseBranch)

  const blocked =
    props.noHarness !== null || awaitingModels || (startsIn === null && !withoutRepository)

  return props.children({
    where,
    localSkills,
    repository,
    startsIn,
    harness: choice.harness,
    problem:
      props.noHarness ?? settledProblem(defaults) ?? settledProblem(branches) ?? folder.problem,
    input: blocked ? null : { checkout: startsIn, place: where.place, localSkills, ...choice },
    pickers: (
      <>
        <ModelPicker
          harness={choice.harness}
          placeKey={placeKey(where.place)}
          model={choice.model}
          effort={choice.effort}
          onChange={chooseModel}
          harnessChoice={harnessChoice}
        />
        {asksPermission(where.place) && (
          <PermissionModePicker
            harness={choice.harness}
            permissionMode={startingPermissionMode(
              where.place,
              choice.harness,
              choice.permissionMode,
            )}
            onChange={choosePermissionMode}
          />
        )}
      </>
    ),
    chips: (
      <>
        {props.providers.length > 0 && (
          <ChipSelect
            label="Where the Thread runs"
            icon={<PlaceIcon aria-hidden />}
            className={minorChip}
            value={placeKey(where.place)}
            items={[
              { value: placeKey(localPlace), label: placeNames["local"] },
              ...props.providers.map((provider) => ({
                value: placeKey(SandboxPlace.make({ providerId: provider.id })),
                label: provider.name,
              })),
            ]}
            onValueChange={(chosen) => props.onPlaceChange(placeOfKey(chosen))}
          />
        )}
        <ChipSelect
          label="Repository"
          icon={<FolderGit2 aria-hidden />}
          value={withoutRepository ? NO_REPOSITORY : (key ?? null)}
          items={[
            ...(optional ? [{ value: NO_REPOSITORY, label: repositoryName(null) }] : []),
            ...props.repositories.map((choosable) => ({
              value: repositoryKey(choosable.repository),
              label: repositoryName(choosable.repository),
              title: choosable.title,
            })),
          ]}
          onValueChange={props.onRepositoryChange}
          placeholder="No repositories"
          action={
            where.choosesFolder
              ? {
                  label: "Choose folder…",
                  icon: <FolderPlus aria-hidden />,
                  onSelect: () => void folder.choose(),
                  disabled: folder.waiting,
                }
              : undefined
          }
        />
        {!withoutRepository && !(repository && isLocalFolder(repository)) && (
          <ChipSelect
            key={branchContext}
            label="Base branch"
            icon={<GitBranch aria-hidden />}
            className={minorChip}
            value={baseBranch}
            items={(listed ?? (baseBranch === null ? [] : [baseBranch])).map((branch) => ({
              value: branch,
              label: branch,
            }))}
            onOpenChange={(open) => open && setBrowsed(branchContext)}
            onValueChange={(branch) => key !== undefined && props.setBase(branchContext, branch)}
            placeholder={key === undefined ? "No branches" : "Loading branches…"}
            disabled={Option.isNone(defaultBranch) || key === undefined}
            busy={defaults.waiting || branches.waiting}
          />
        )}
        {sandbox && (
          <label
            htmlFor={localSkillsId}
            className={cn(chip, "flex cursor-pointer items-center rounded-md")}
          >
            <Checkbox
              id={localSkillsId}
              checked={sendLocalSkills}
              onCheckedChange={setSendLocalSkills}
            />
            Local skills
          </label>
        )}
      </>
    ),
  })
}

const startIn = (
  repository: ThreadRepository | undefined,
  baseBranch: string | null,
): ThreadStart | null => {
  if (repository === undefined) return null

  if (isLocalFolder(repository)) return repository

  return baseBranch === null ? null : { repository, baseBranch }
}

const pickBase = (
  chosen: string | undefined,
  listed: ReadonlyArray<string> | null,
  defaultBranch: string | null,
) => {
  if (chosen === undefined) return defaultBranch

  if (listed === null) return null

  return listed.includes(chosen) ? chosen : defaultBranch
}

function PrefetchBranches(props: { checkout: LocalCheckout }) {
  useAtomValue(newThreadDefaultBranchAtom(placeKey(localPlace), props.checkout.repository))
  useAtomValue(newThreadBranchesAtom(placeKey(localPlace), props.checkout.repository))

  return null
}
