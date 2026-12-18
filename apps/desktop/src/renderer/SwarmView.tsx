import { RegistryContext, useAtom, useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { localPlace, repositoryKey, type Swarm, type Thread } from "@glass/contracts"
import { useRouter, useParams } from "@tanstack/react-router"
import { cn } from "cn"
import { DateTime, Exit, Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { FileDiff, Network, Power, RefreshCw, Trash2 } from "lucide-react"
import { useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Toggle } from "@/components/ui/toggle"
import { ReadOnlyDiff } from "./ChangedFilesView"
import { LoadProblem } from "./ChangesWithFeedback"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { ProblemAlert } from "./ProblemAlert"
import { settledProblem, streamProblem } from "./problems"
import { SidePanel, SidePanelLayout, SidePanelMain, threadPaneWidthAtom } from "./SidePanel"
import { rememberPlace } from "./savedPlace"
import { standingsAtom } from "./standing"
import {
  removeSwarmAtom,
  swarmMessagesAtom,
  swarmPowerAtom,
  swarmsAtom,
  swarmTitle,
} from "./swarmArea"
import { SwarmHistory, SwarmReply } from "./SwarmMessages"
import { SwarmRoster } from "./SwarmRoster"
import { threadColumn } from "./threadColumn"
import { ThreadFrame } from "./ThreadFrame"
import { useThreadPullRequests } from "./ThreadPullRequest"
import { threadChangesAtom, ThreadChangesKey, threadsAtom } from "./threadsArea"

const notice = (contents: ReactNode) => (
  <ThreadFrame label="Swarm" heading={<h1 className="font-medium">Swarm</h1>} details={null}>
    <div className="p-6 text-sm text-muted-foreground">{contents}</div>
  </ThreadFrame>
)

export function SwarmPage() {
  const { swarmId } = useParams({ from: "/threads/swarm/$swarmId" })
  const result = AsyncResult.all([useAtomValue(swarmsAtom), useAtomValue(threadsAtom)])
  const reloadSwarms = useAtomRefresh(swarmsAtom)
  const reloadThreads = useAtomRefresh(threadsAtom)

  return AsyncResult.builder(result)
    .onInitial(() => notice(<output>Loading swarm…</output>))
    .onFailure((cause) =>
      notice(
        <ProblemAlert
          problem={streamProblem(cause)}
          action={{
            label: "Retry",
            run: () => {
              reloadSwarms()
              reloadThreads()
            },
          }}
        />,
      ),
    )
    .onSuccess(([swarms, threads]) => {
      const swarm = swarms.find((s) => s.id === swarmId)

      return swarm ? (
        <SwarmView
          key={swarmId}
          swarm={swarm}
          threads={threads.filter((t) => t.swarmId === swarmId)}
        />
      ) : (
        notice("This swarm is gone. Choose another from Threads.")
      )
    })
    .render()
}

function RemoveSwarm({ id }: { id: string }) {
  const router = useRouter()
  const [confirm, setConfirm] = useState(false)
  const checkbox = useId()
  const [discard, setDiscard] = useState(false)
  const [status, remove] = useAtom(removeSwarmAtom(id), { mode: "promiseExit" })
  const problem = settledProblem(status, "Couldn't remove the swarm")

  const accept = async () => {
    if (Exit.isFailure(await remove(discard))) return

    const stillOpen = router.state.matches.some(
      (match) => match.routeId === "/threads/swarm/$swarmId" && match.params.swarmId === id,
    )

    if (stillOpen) await router.navigate({ to: "/threads/new", replace: true })
  }

  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Remove swarm"
        onClick={() => {
          setDiscard(false)
          setConfirm(true)
        }}
      >
        <Trash2 aria-hidden />
      </Button>
      <ConfirmationDialog
        open={confirm}
        title="Remove this swarm?"
        description="This stops its agents and removes the conversation, member transcripts and shared worktree. The branch and commits stay."
        confirmLabel={discard ? "Discard changes and remove" : "Remove swarm"}
        pending={status.waiting}
        onCancel={() => setConfirm(false)}
        onConfirm={() => void accept()}
      >
        {problem && <ProblemAlert problem={problem} />}
        <label htmlFor={checkbox} className="flex items-center gap-2 text-sm">
          <Checkbox
            id={checkbox}
            disabled={status.waiting}
            checked={discard}
            onCheckedChange={setDiscard}
          />{" "}
          Discard uncommitted changes
        </label>
      </ConfirmationDialog>
    </>
  )
}

type Pane = "chat" | "changes" | null

function SwarmView({ swarm, threads }: { swarm: Swarm; threads: ReadonlyArray<Thread> }) {
  const result = useAtomValue(swarmMessagesAtom(swarm.id))
  const reload = useAtomRefresh(swarmMessagesAtom(swarm.id))

  const { public: shared = [], peers: peerMessages = [] } = useMemo(
    () =>
      Object.groupBy(
        Option.getOrElse(AsyncResult.value(result), () => []),
        (message) => message.audience,
      ),
    [result],
  )

  const [power, switchPower] = useAtom(swarmPowerAtom(swarm.id), { mode: "promiseExit" })

  const problem = settledProblem(
    power,
    swarm.on ? "Couldn't turn the swarm off" : "Couldn't turn the swarm on",
  )

  const [pane, setPane] = useState<Pane>(null)
  const registry = useContext(RegistryContext)

  useEffect(() => {
    rememberPlace(registry, { area: "threads", swarmId: swarm.id })
  }, [registry, swarm.id])

  const byId = new Map(threads.map((thread) => [thread.id, thread]))
  const workspace = swarm.members.map((m) => byId.get(m.threadId)).find((t) => t !== undefined)

  const prs = useThreadPullRequests()
  const close = () => setPane(null)

  return (
    <ThreadFrame
      label="Swarm"
      heading={
        <>
          <Network aria-hidden className="size-4 shrink-0" />
          <h1 className="min-w-0 flex-1 truncate font-medium" title={swarm.objective}>
            {swarmTitle(swarm)}
          </h1>
          {workspace && (
            <Toggle
              pressed={pane === "changes"}
              onPressedChange={(pressed) => setPane(pressed ? "changes" : null)}
              size="sm"
            >
              <FileDiff aria-hidden /> Changes
            </Toggle>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void switchPower(!swarm.on)}
            disabled={power.waiting}
            title={
              swarm.on
                ? "Cancel queued swarm messages and let running Turns finish"
                : "Resume coordination without starting work"
            }
          >
            <Power aria-hidden /> {swarm.on ? "Turn off" : "Turn on"}
          </Button>
          {!swarm.on && <RemoveSwarm id={swarm.id} />}
        </>
      }
      details={{
        place: localPlace,
        repository: repositoryKey(swarm.repository),
        branch: workspace?.branch ?? undefined,
        baseBranch: swarm.baseBranch,
        pullRequest: workspace && prs.get(workspace.id),
        subscriptions: null,
        skillPacks: [],
        localSkills: false,
        actions: null,
      }}
    >
      <SidePanelLayout label="Swarm layout">
        <SidePanelMain>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="max-h-[45%] shrink-0 overflow-y-auto px-6 pt-4">
              <div className={cn(threadColumn, "space-y-2")}>
                {problem && <ProblemAlert problem={problem} />}
                {AsyncResult.isFailure(result) && (
                  <ProblemAlert
                    problem={streamProblem(result.cause)}
                    action={{ label: "Reconnect", run: reload }}
                  />
                )}
                <SwarmRoster
                  swarm={swarm}
                  threads={byId}
                  chat={pane === "chat"}
                  count={peerMessages.length}
                  showChat={(open) => setPane(open ? "chat" : null)}
                />
              </div>
            </div>
            <SwarmHistory swarm={swarm} messages={shared} />
            <SwarmReply swarm={swarm} />
          </div>
        </SidePanelMain>
        {pane === "chat" && (
          <SidePanel
            name="Peer conversation"
            heading="Peer conversation"
            width={threadPaneWidthAtom}
            onClose={close}
          >
            <SwarmHistory swarm={swarm} messages={peerMessages} peers />
          </SidePanel>
        )}
        {pane === "changes" && workspace && (
          <SwarmChanges threadId={workspace.id} threads={threads} onClose={close} />
        )}
      </SidePanelLayout>
    </ThreadFrame>
  )
}

function SwarmChanges({
  threadId,
  threads,
  onClose,
}: {
  threadId: string
  threads: ReadonlyArray<Thread>
  onClose: () => void
}) {
  const latest = useAtomValue(standingsAtom, (standing) =>
    threads.reduce<string | null>((last, thread) => {
      const state = standing(thread.id)

      if (!("ended" in state) || !state.ended) return last
      const ended = DateTime.formatIso(state.ended.at)

      return last === null || ended > last ? ended : last
    }, null),
  )

  const source = threadChangesAtom(new ThreadChangesKey({ threadId, lastEnded: latest }))
  const result = useAtomValue(source)
  const refresh = useAtomRefresh(source)
  const changes = Option.getOrNull(AsyncResult.value(result))

  return (
    <SidePanel
      name="Changes"
      heading="Shared changes"
      width={threadPaneWidthAtom}
      onClose={onClose}
      actions={
        <Button variant="ghost" size="icon-sm" aria-label="Refresh changes" onClick={refresh}>
          <RefreshCw aria-hidden />
        </Button>
      }
    >
      <LoadProblem result={result} retry={refresh} />
      {AsyncResult.isInitial(result) && (
        <output className="p-6 text-sm text-muted-foreground">Loading changes…</output>
      )}
      {changes && <ReadOnlyDiff changes={changes.files} />}
    </SidePanel>
  )
}
