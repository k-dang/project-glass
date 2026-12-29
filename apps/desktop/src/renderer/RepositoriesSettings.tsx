import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type FollowedRepository,
  type GitRepository,
  isLocalFolder,
  isOnGitHub,
  LocalCheckout,
  repositoryKey,
} from "@glass/contracts"
import { Effect, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { TooltipHint } from "@/components/ui/tooltip"
import { Backend, backendRuntime } from "./backend"
import { useConnection } from "./connection"
import { repositoriesAtom, useFollowedRepositories } from "./followedRepositories"
import { describeSource, problemOf, settledProblem } from "./problems"
import { noteSaved, readAgain, savingFn } from "./savedSetting"
import {
  SettingAlert,
  SettingEmpty,
  SettingField,
  SettingLoading,
  SettingRow,
  SettingsGroup,
  SettingsPage,
} from "./SettingsPage"
import { localCheckoutsAtom, repositoryName } from "./threadsArea"
import { WorktreesSettings } from "./WorktreesSettings"

interface SetupCommandChange {
  readonly repository: GitRepository
  readonly command: string | null
}

const setSetupCommandAtom = localCheckoutsAtom.pipe(
  Atom.optimisticFn({
    reducer: (current, change: SetupCommandChange) =>
      AsyncResult.map(current, (checkouts) =>
        checkouts.map((checkout) =>
          repositoryKey(checkout.repository) === repositoryKey(change.repository)
            ? new LocalCheckout({
                repository: checkout.repository,
                path: checkout.path,
                setupCommand: change.command,
              })
            : checkout,
        ),
      ),
    fn: savingFn((change: SetupCommandChange) =>
      Backend.use((backend) => backend.SetSetupCommand(change)),
    ),
  }),
  Atom.keepAlive,
)

interface FolderChoice {
  readonly repository: FollowedRepository
  readonly path: string
}

const linkFolderAtom = backendRuntime.fn((choice: FolderChoice, get) =>
  Backend.use((backend) => backend.LinkLocalCheckout(choice)).pipe(
    Effect.tap(() => readAgain(get, localCheckoutsAtom)),
    Effect.tap(() => noteSaved(get)),
  ),
)

export function RepositoriesSettings() {
  return (
    <SettingsPage section="repositories">
      <SettingsGroup>
        <ConnectionRow />
      </SettingsGroup>
      <RepositoryList />
      <WorktreesSettings />
    </SettingsPage>
  )
}

function ConnectionRow() {
  const { result, retry } = useConnection()

  return AsyncResult.builder(result)
    .onInitialOrWaiting(() => <SettingLoading>Connecting to GitHub…</SettingLoading>)
    .onFailure((cause) => (
      <SettingAlert problem={problemOf(cause)} action={{ label: "Try again", run: retry }} />
    ))
    .onSuccess((connection) => (
      <SettingRow
        setting="github-connection"
        description={`Signed in with ${describeSource(connection.tokenSource)}.`}
      >
        <span className="text-sm">@{connection.login}</span>
      </SettingRow>
    ))
    .render()
}

interface ListedRepository {
  readonly repository: GitRepository
  readonly followed: boolean
  readonly checkout: LocalCheckout | undefined
}

const listRepositories = (
  followed: ReadonlyArray<FollowedRepository>,
  checkouts: ReadonlyArray<LocalCheckout>,
): ReadonlyArray<ListedRepository> => {
  const followedKeys = new Set(followed.map(repositoryKey))

  const checkoutOf = new Map(
    checkouts.map((checkout) => [repositoryKey(checkout.repository), checkout]),
  )

  return [
    ...followed.map((repository) => ({
      repository,
      followed: true,
      checkout: checkoutOf.get(repositoryKey(repository)),
    })),
    ...checkouts.flatMap((checkout) =>
      isLocalFolder(checkout.repository) || followedKeys.has(repositoryKey(checkout.repository))
        ? []
        : [{ repository: checkout.repository, followed: false, checkout }],
    ),
  ]
}

export function RepositoryList() {
  const lists = AsyncResult.all([useAtomValue(repositoriesAtom), useAtomValue(localCheckoutsAtom)])
  const retryFollowed = useAtomRefresh(repositoriesAtom)
  const retryCheckouts = useAtomRefresh(localCheckoutsAtom)
  const commandProblem = settledProblem(useAtomValue(setSetupCommandAtom))

  const linkProblem = settledProblem(useAtomValue(linkFolderAtom))

  const loaded = Option.getOrNull(AsyncResult.value(lists))
  const loadProblem = settledProblem(lists)
  const listed = loaded && listRepositories(...loaded)

  return (
    <SettingsGroup
      setting="repository-list"
      description="Glass runs a Local checkout's setup command in each new worktree, before the agent starts."
    >
      {listed !== null && <FollowForm />}
      {listed === null && loadProblem === null && (
        <SettingLoading>Loading repositories…</SettingLoading>
      )}
      {listed?.length === 0 && <SettingEmpty>No followed repositories yet.</SettingEmpty>}
      {listed !== null && listed.length > 0 && (
        <ul aria-label="Repositories" className="divide-y">
          {listed.map((row) => (
            <li key={repositoryKey(row.repository)}>
              <RepositoryRow {...row} />
            </li>
          ))}
        </ul>
      )}
      {loadProblem !== null && (
        <SettingAlert
          problem={loadProblem}
          action={{
            label: "Retry",
            run: () => {
              retryFollowed()
              retryCheckouts()
            },
          }}
        />
      )}
      {commandProblem !== null && <SettingAlert problem={commandProblem} />}
      {linkProblem !== null && <SettingAlert problem={linkProblem} />}
    </SettingsGroup>
  )
}

function FollowForm() {
  const { input, setInput, saving, savingTyped, followTyped, problem } = useFollowedRepositories()

  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          followTyped()
        }}
      >
        <fieldset disabled={saving}>
          <SettingField
            setting="follow-repository"
            description="It joins your PR lists. You can still open any PR directly."
            wide
          >
            <Input
              placeholder="owner/repo or GitHub URL"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              spellCheck={false}
            />
            <Button type="submit" disabled={saving || input.trim() === ""}>
              {savingTyped ? "Following…" : "Follow"}
            </Button>
          </SettingField>
        </fieldset>
      </form>
      {problem !== null && <SettingAlert problem={problem} />}
    </>
  )
}

function RepositoryRow({ repository, followed, checkout }: ListedRepository) {
  const name = repositoryName(repository)

  return (
    <SettingRow
      wide
      label={name}
      description={
        checkout === undefined ? (
          "No Local checkout. Choose its folder to run local Threads in it."
        ) : (
          <CheckoutPath path={checkout.path} />
        )
      }
    >
      {checkout !== undefined && (
        <SetupCommandInput repository={repository} saved={checkout.setupCommand} />
      )}
      {checkout === undefined && isOnGitHub(repository) && (
        <ChooseFolderButton repository={repository} />
      )}
      {isOnGitHub(repository) && <FollowButton repository={repository} followed={followed} />}
    </SettingRow>
  )
}

function CheckoutPath({ path }: { path: string }) {
  const folderStart = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"), 0)

  return (
    <TooltipHint type="label" content={<span className="font-mono break-all">{path}</span>}>
      <span className="flex w-fit max-w-full font-mono text-xs">
        <span className="truncate">{path.slice(0, folderStart)}</span>
        <span className="max-w-full shrink-0 truncate">{path.slice(folderStart)}</span>
      </span>
    </TooltipHint>
  )
}

function ChooseFolderButton({ repository }: { repository: FollowedRepository }) {
  const linking = useAtomValue(linkFolderAtom)
  const link = useAtomSet(linkFolderAtom)

  const choose = async () => {
    const path = await window.glass.chooseFolder()

    if (path !== null) link({ repository, path })
  }

  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={`Choose folder for ${repositoryName(repository)}`}
      disabled={linking.waiting}
      onClick={() => void choose()}
    >
      Choose folder…
    </Button>
  )
}

function FollowButton(props: { repository: FollowedRepository; followed: boolean }) {
  const { repository, followed } = props
  const following = useFollowedRepositories()
  const verb = followed ? "Unfollow" : "Follow"

  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={`${verb} ${repositoryName(repository)}`}
      disabled={following.saving}
      onClick={() => (followed ? following.unfollow(repository) : following.follow(repository))}
    >
      {following.isSaving(repository) ? `${verb}ing…` : verb}
    </Button>
  )
}

function SetupCommandInput(props: { repository: GitRepository; saved: string | null }) {
  const { repository, saved } = props
  const save = useAtomSet(setSetupCommandAtom)
  const [draft, setDraft] = useState<string | null>(null)

  const commit = () => {
    if (draft === null) return

    const trimmed = draft.trim()
    const command = trimmed === "" ? null : trimmed
    setDraft(null)

    if (command !== saved) save({ repository, command })
  }

  return (
    <Input
      value={draft ?? saved ?? ""}
      placeholder="No setup command"
      aria-label={`Setup command for ${repositoryName(repository)}`}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit()
      }}
      className="font-mono text-xs md:text-xs"
    />
  )
}
