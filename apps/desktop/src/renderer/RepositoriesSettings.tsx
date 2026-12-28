import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  type FollowedRepository,
  type GitRepository,
  isLocalFolder,
  isOnGitHub,
  LocalCheckout,
  repositoryKey,
} from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Backend } from "./backend"
import { useConnection } from "./connection"
import { repositoriesAtom, useFollowedRepositories } from "./followedRepositories"
import { describeSource, problemOf, settledProblem } from "./problems"
import { savingFn } from "./savedSetting"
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
        label="GitHub connection"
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

  const loaded = Option.getOrNull(AsyncResult.value(lists))
  const loadProblem = settledProblem(lists)
  const listed = loaded && listRepositories(...loaded)

  return (
    <SettingsGroup
      title="Followed repositories and Local checkouts"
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
            label="Follow a repository"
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
      wide={checkout !== undefined}
      label={name}
      description={
        checkout === undefined ? (
          "No Local checkout. You link one when you start a Thread."
        ) : (
          <span className="font-mono text-xs break-all">{checkout.path}</span>
        )
      }
    >
      {checkout !== undefined && (
        <SetupCommandInput repository={repository} saved={checkout.setupCommand} />
      )}
      {isOnGitHub(repository) && <FollowButton repository={repository} followed={followed} />}
    </SettingRow>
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
