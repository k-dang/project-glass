import { useAtom, useAtomRefresh, useAtomValue } from "@effect/atom-react"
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
  const followed = useAtomValue(repositoriesAtom)
  const retryFollowed = useAtomRefresh(repositoriesAtom)
  const checkouts = useAtomValue(localCheckoutsAtom)
  const retryCheckouts = useAtomRefresh(localCheckoutsAtom)
  const [savedCommand, saveCommand] = useAtom(setSetupCommandAtom)
  const following = useFollowedRepositories()

  const loadedFollowed = Option.getOrNull(AsyncResult.value(followed))
  const loadedCheckouts = Option.getOrNull(AsyncResult.value(checkouts))
  const followedProblem = settledProblem(followed)
  const checkoutsProblem = settledProblem(checkouts)
  const commandProblem = settledProblem(savedCommand)

  const listed =
    loadedFollowed === null ? null : listRepositories(loadedFollowed, loadedCheckouts ?? [])

  return (
    <SettingsGroup
      title="Followed repositories and Local checkouts"
      description="Glass runs a Local checkout's setup command in each new worktree, before the agent starts."
    >
      {listed !== null && <FollowForm following={following} />}
      {following.problem !== null && <SettingAlert problem={following.problem} />}
      {listed === null ? (
        followedProblem === null ? (
          <SettingLoading>Loading followed repositories…</SettingLoading>
        ) : (
          <SettingAlert problem={followedProblem} action={{ label: "Retry", run: retryFollowed }} />
        )
      ) : listed.length === 0 ? (
        <SettingEmpty>No followed repositories yet.</SettingEmpty>
      ) : (
        <ul aria-label="Repositories" className="divide-y">
          {listed.map((row) => (
            <li key={repositoryKey(row.repository)}>
              <RepositoryRow
                {...row}
                checkoutsLoaded={loadedCheckouts !== null}
                following={following}
                onCommand={(command) => saveCommand({ repository: row.repository, command })}
              />
            </li>
          ))}
        </ul>
      )}
      {checkoutsProblem !== null && (
        <SettingAlert
          problem={checkoutsProblem}
          action={{ label: "Try again", run: retryCheckouts }}
        />
      )}
      {commandProblem !== null && <SettingAlert problem={commandProblem} />}
    </SettingsGroup>
  )
}

type Following = ReturnType<typeof useFollowedRepositories>

function FollowForm({ following }: { following: Following }) {
  const { input, setInput, saving, savingTyped, followTyped } = following

  return (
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
  )
}

function RepositoryRow(
  props: ListedRepository & {
    checkoutsLoaded: boolean
    following: Following
    onCommand: (command: string | null) => void
  },
) {
  const { repository, followed, checkout, following } = props
  const name = repositoryName(repository)

  return (
    <SettingRow
      wide={checkout !== undefined}
      label={name}
      description={
        checkout === undefined ? (
          props.checkoutsLoaded ? (
            "No Local checkout. You link one when you start a Thread."
          ) : undefined
        ) : (
          <span className="font-mono text-xs break-all">{checkout.path}</span>
        )
      }
    >
      {checkout !== undefined && (
        <SetupCommandInput name={name} saved={checkout.setupCommand} onChange={props.onCommand} />
      )}
      {isOnGitHub(repository) && (
        <FollowButton repository={repository} followed={followed} following={following} />
      )}
    </SettingRow>
  )
}

function FollowButton(props: {
  repository: FollowedRepository
  followed: boolean
  following: Following
}) {
  const { repository, followed, following } = props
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

function SetupCommandInput(props: {
  name: string
  saved: string | null
  onChange: (command: string | null) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)

  const commit = () => {
    if (draft === null) return

    const trimmed = draft.trim()
    const command = trimmed === "" ? null : trimmed
    setDraft(null)

    if (command !== props.saved) props.onChange(command)
  }

  return (
    <Input
      value={draft ?? props.saved ?? ""}
      placeholder="No setup command"
      aria-label={`Setup command for ${props.name}`}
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
