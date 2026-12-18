import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type Thread,
  AgentHarness,
  harnessDefinitions,
  type ThreadPlace,
  asksPermission,
  type ChosenSkills,
  type FollowedRepository,
  turnedOff,
  startingPermissionMode,
  type HarnessStatuses,
  type LocalCheckout,
  type ModelChoice,
  type NewThread,
  type PermissionMode,
  repositoryKey,
  SandboxPlace,
  type SandboxProviderInfo,
  localPlace,
} from "@glass/contracts"
import { Exit, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { FolderGit2, FolderPlus, GitBranch } from "lucide-react"
import { type ReactNode, useCallback, useState } from "react"
import {
  threadsAtom,
  visibleThread,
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
} from "./threadsArea"
import type { BackendError } from "./backend"
import { ChipSelect, minorChip } from "./chips"
import { repositoriesAtom } from "./FollowedRepositories"
import { ModelPicker, selectedModel } from "./ModelPicker"
import { PermissionModePicker } from "./PermissionModePicker"
import { ProblemAlert } from "./ProblemAlert"
import { type Problem, problemOf, settledProblem, streamProblem } from "./problems"
import { useSkillChoice } from "./skillChoice"
import { pendingLaunchAtom } from "./swarmArea"
import { LocalSkillsToggle, SharedSkillNames, SkillPackPicker } from "./SkillPackPicker"

type HarnessChoice = {
  readonly harness: AgentHarness
  readonly permissionMode: PermissionMode | null
} & ModelChoice

interface Choosable {
  readonly repository: FollowedRepository
  readonly title?: string | undefined
}

type Followed = Atom.Type<typeof repositoriesAtom>

interface PlaceOptions {
  readonly place: ThreadPlace
  readonly describe: (key: string | undefined) => string
  readonly starting: (key: string, baseBranch: string) => string
  readonly choosesFolder: boolean
  readonly harnesses: readonly [AgentHarness, ...Array<AgentHarness>]
}

interface LocationSetup {
  readonly repository: FollowedRepository | undefined
  readonly baseBranch: string | null
  readonly problem: Problem | null
  readonly chips: ReactNode
}

export interface SwarmSetup extends LocationSetup {
  readonly harnesses: ReadonlyArray<AgentHarness>
  readonly choice: HarnessChoice
  readonly statuses: HarnessStatuses | null
}

export interface Setup extends LocationSetup {
  readonly where: PlaceOptions
  readonly harness: AgentHarness
  readonly skills: ChosenSkills
  readonly blocked: boolean
  readonly input: Omit<NewThread, "message" | "images"> | null
  readonly pickers: ReactNode
}

const localOptions: PlaceOptions = {
  place: localPlace,
  describe: (key) =>
    key === undefined
      ? "Choose a folder you cloned a GitHub repository into."
      : "The agent works on a branch of its own.",
  starting: (key, baseBranch) => `Making the Thread's copy of ${key} from ${baseBranch}…`,
  choosesFolder: true,
  harnesses: AgentHarness.literals,
}

const inSandboxOf = ({ id, name, harnesses }: SandboxProviderInfo): PlaceOptions => ({
  place: SandboxPlace.make({ providerId: id }),
  describe: (key) =>
    key === undefined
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

const noDefaultBranch: Atom.Atom<AsyncResult.AsyncResult<string | null, BackendError>> = Atom.make(
  AsyncResult.success(null),
)

const unlistedBranches: Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<string>, BackendError>> =
  Atom.make(AsyncResult.initial())

interface SetupProps {
  readonly renderSwarm?: ((setup: SwarmSetup) => ReactNode) | undefined
  readonly repository: string | undefined
  readonly onRepositoryChange: (key: string) => void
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
        newest={Option.getOrElse(AsyncResult.value(threads), () => []).find(visibleThread)}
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
  readonly statuses: HarnessStatuses | null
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

  const place = props.renderSwarm
    ? localPlace
    : (chosenPlace ?? defaultPlace(newest, providers, props.checkouts.length > 0))

  const provider = Predicate.isTagged(place, "sandbox")
    ? providers.find(({ id }) => id === place.providerId)
    : undefined

  const where = provider === undefined ? localOptions : inSandboxOf(provider)

  const placeContext = placeKey(where.place)

  const status = useAtomValue(harnessStatusesAtom(placeContext))
  const statuses = AsyncResult.isSuccess(status) ? status.value : null

  if (
    props.renderSwarm &&
    (AsyncResult.isInitial(status) ||
      (statuses &&
        Object.values(statuses).some(Predicate.isTagged("Checking")) &&
        !Object.values(statuses).some(Predicate.isTagged("Usable"))))
  )
    return <output className="p-6 text-sm text-muted-foreground">Checking local agents…</output>

  const enabled = offeredHarnesses(where.harnesses, statuses)
  const picked = harnesses[placeContext]
  const usual = newest?.harness ?? "claude-code"

  const runs = (offeredHarness: AgentHarness) =>
    !Predicate.isTagged(statuses?.[offeredHarness], "Unusable")

  const offered = props.renderSwarm
    ? enabled.filter((h) => Predicate.isTagged(statuses?.[h], "Usable"))
    : enabled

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

  const unavailable = () => {
    if (props.renderSwarm && AsyncResult.isFailure(status)) return streamProblem(status.cause)

    if (offered.length > 0) return null

    if (enabled.length === 0) return everyHarnessOff(where.harnesses, statuses)

    return {
      title: "No local agent is available",
      detail: "Check your agent harnesses in Settings.",
    }
  }

  const choices: Omit<Choices, keyof SetupProps> = {
    statuses,
    providers: props.renderSwarm ? [] : providers,
    where,
    offered,
    noHarness: unavailable(),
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
        props.checkouts.map((linked) => (
          <PrefetchBranches key={repositoryKey(linked.repository)} checkout={linked} />
        ))}
      <Chosen
        key={props.resetKey}
        renderSwarm={props.renderSwarm}
        repository={props.repository}
        onRepositoryChange={props.onRepositoryChange}
        {...choices}
        repositories={repositories}
      >
        {props.children}
      </Chosen>
    </>
  )
}

function Chosen(props: Choices & { repositories: ReadonlyArray<Choosable> }) {
  const { where, newest } = props
  const folder = useChooseFolder(props.onRepositoryChange)
  const pending = useAtomValue(pendingLaunchAtom)
  const launch = props.renderSwarm ? pending : null
  const PlaceIcon = placeIcons[where.place._tag]

  const find = (key: string | undefined) =>
    props.repositories.find(({ repository }) => repositoryKey(repository) === key)?.repository

  const repository =
    find(props.repository) ??
    (launch && find(repositoryKey(launch.repository))) ??
    find(newest === undefined ? undefined : repositoryKey(newest.repository)) ??
    props.repositories[0]?.repository

  const key = repository === undefined ? undefined : repositoryKey(repository)
  const branchContext = JSON.stringify([placeKey(where.place), key])
  const [browsed, setBrowsed] = useState<string | null>(null)

  const defaults = useAtomValue(
    repository === undefined
      ? noDefaultBranch
      : newThreadDefaultBranchAtom(placeKey(where.place), repository),
  )

  const chosenBase =
    props.bases[branchContext] ??
    (launch && repositoryKey(launch.repository) === key ? launch.baseBranch : undefined)

  const readsBranchList = chosenBase !== undefined || browsed === branchContext

  const branches = useAtomValue(
    repository === undefined || !readsBranchList
      ? unlistedBranches
      : newThreadBranchesAtom(placeKey(where.place), repository),
  )

  const defaultBranch = AsyncResult.value(defaults)
  const listed = Option.getOrNull(AsyncResult.value(branches))

  const baseBranch = pickBase(chosenBase, listed, Option.getOrNull(defaultBranch))

  const location: LocationSetup = {
    repository,
    baseBranch,
    problem:
      props.noHarness ?? settledProblem(defaults) ?? settledProblem(branches) ?? folder.problem,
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
          value={key ?? null}
          items={props.repositories.map((choosable) => ({
            value: repositoryKey(choosable.repository),
            label: repositoryKey(choosable.repository),
            title: choosable.title,
          }))}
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
      </>
    ),
  }

  if (props.renderSwarm)
    return props.renderSwarm({
      ...location,
      harnesses: props.offered,
      choice: props.choice,
      statuses: props.statuses,
    })

  return <SingleAgent choices={props} location={location} />
}

function SingleAgent({ choices: props, location }: { choices: Choices; location: LocationSetup }) {
  const { where, setChoice } = props
  const { repository, baseBranch } = location
  const skills = useSkillChoice(where.place, props.choice.harness)
  const offered = useAtomValue(agentModelsAtom(props.choice.harness, placeKey(where.place)))

  const models = Option.getOrNull(AsyncResult.value(offered))

  const model = models && selectedModel(models, props.choice.model)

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

  const chosenSkills = { skillPacks: skills.chosen, localSkills: skills.sendsLocalSkills }

  return props.children({
    where,
    skills: chosenSkills,
    repository,
    baseBranch,
    harness: choice.harness,
    blocked:
      props.noHarness !== null ||
      baseBranch === null ||
      awaitingModels ||
      !AsyncResult.isSuccess(skills.listed),
    problem:
      props.noHarness ??
      settledProblem(skills.listed) ??
      settledProblem(skills.localNamesListed) ??
      location.problem,
    input:
      props.noHarness !== null || repository === undefined || baseBranch === null || awaitingModels
        ? null
        : {
            repository,
            baseBranch,
            place: where.place,
            ...chosenSkills,
            ...choice,
          },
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
            modes={harnessDefinitions[choice.harness].permissionModes}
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
        {location.chips}
        <SkillPackPicker names={skills.names} chosen={skills.chosen} onChange={skills.setChosen} />
        {skills.offersLocalSkills && (
          <LocalSkillsToggle
            checked={skills.sendsLocalSkills}
            onCheckedChange={skills.setLocalSkills}
          />
        )}
        <SharedSkillNames shared={skills.shared} />
      </>
    ),
  })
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
