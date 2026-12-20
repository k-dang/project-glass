import { useAtom } from "@effect/atom-react"
import {
  type AgentHarness,
  type ModelChoice,
  harnessDefinitions,
  localPlace,
  PermissionMode,
  type SwarmPeer,
} from "@glass/contracts"
import { useNavigate } from "@tanstack/react-router"
import { Array as Arr, Exit, Predicate } from "effect"
import { Atom } from "effect/reactivity"
import { LoaderCircle, Plus, X } from "lucide-react"
import { useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ChipSelect } from "./chips"
import { toast } from "@/components/ui/toast"
import { newThreadComposer, useLeft, usePersistedComposer } from "./composer"
import { DitherGlow } from "./DitherGlow"
import { MessageBox } from "./MessageBox"
import { ModelPicker, selectedModel } from "./ModelPicker"
import { PermissionModePicker } from "./PermissionModePicker"
import { problemOf, settledProblem } from "./problems"
import { startSwarmAtom, useRetryKey } from "./swarmArea"
import { ThreadFrame } from "./ThreadFrame"
import { placeKey } from "./threadsArea"
import type { SwarmSetup } from "./ThreadSetup"

type Row = { key: string; peer: SwarmPeer }

const policies = [
  { value: "ask", label: "Ask me" },
  { value: "fixed", label: "Fixed team" },
  { value: "allow", label: "Allow recruitment" },
] as const

const policyAtom = Atom.make<{ mode: (typeof policies)[number]["value"]; limit: string }>({
  mode: "ask",
  limit: "4",
}).pipe(Atom.keepAlive)

const rosterAtom = Atom.make<{ agents: Row[]; permissionMode: PermissionMode } | null>(null).pipe(
  Atom.keepAlive,
)

const supports = (rows: Row[], candidate: PermissionMode) =>
  rows.every(({ peer }) => harnessDefinitions[peer.harness].permissionModes.includes(candidate))

const agent = (harness: AgentHarness, choice?: ModelChoice | null): Row => ({
  key: crypto.randomUUID(),
  peer: { harness, model: choice?.model ?? null, effort: choice?.effort ?? null },
})

const nextHarness = (setup: SwarmSetup, agents: ReadonlyArray<Row>) =>
  setup.harnesses.find((h) => !agents.some(({ peer }) => peer.harness === h)) ??
  setup.choice.harness

export function SwarmDraft({ setup, mode }: { setup: SwarmSetup; mode: ReactNode }) {
  const navigate = useNavigate()
  const [composed, setComposed] = usePersistedComposer(newThreadComposer)
  const [starting, start] = useAtom(startSwarmAtom, { mode: "promiseExit" })
  const request = useRetryKey("launch")
  const left = useLeft()
  const [roster, setRoster] = useAtom(rosterAtom)

  const [submitted, setSubmitted] = useState<{
    composed: typeof composed
    agents: Row[]
    permissionMode: PermissionMode
  } | null>(null)

  const busy = submitted !== null || starting.waiting

  const [initial] = useState(() => {
    const first = agent(setup.choice.harness, setup.choice)

    return [first, agent(nextHarness(setup, [first]))]
  })

  const agents = submitted?.agents ?? roster?.agents ?? initial
  const permissionMode = submitted?.permissionMode ?? roster?.permissionMode ?? "default"

  const [policy, setPolicy] = useAtom(policyAtom)
  const limit = Number(policy.limit)

  const invalidLimit =
    policy.mode === "allow" && (!Number.isSafeInteger(limit) || limit < agents.length)

  const modes = PermissionMode.literals.filter((candidate) => supports(agents, candidate))

  const setAgents = (rows: Row[]) =>
    setRoster({
      agents: rows,
      permissionMode: supports(rows, permissionMode) ? permissionMode : "default",
    })

  const edit = (key: string, peer: SwarmPeer) =>
    setAgents(agents.map((row) => (row.key === key ? { key, peer } : row)))

  const send = async ({ message }: { message: string }) => {
    const peers = agents.map((row) => row.peer)

    if (!setup.repository || !setup.baseBranch || !Arr.isArrayNonEmpty(peers)) return false

    if (invalidLimit) return false

    const input = {
      recruitment: policy.mode === "allow" ? { limit } : policy.mode,
      repository: setup.repository,
      baseBranch: setup.baseBranch,
      objective: message,
      permissionMode,
      peers,
    }

    setSubmitted({ composed, agents, permissionMode })
    setRoster({ agents, permissionMode })
    const result = await start({ id: request.forInput(input), ...input })

    if (Exit.isFailure(result)) {
      setSubmitted(null)

      if (left.current)
        toast({
          type: "error",
          title: "Couldn't start the swarm",
          description: problemOf(result.cause).detail,
        })

      return false
    }

    request.accepted()
    setRoster(null)
    setPolicy({ mode: "ask", limit: "4" })

    if (!left.current)
      void navigate({ to: "/threads/swarm/$swarmId", params: { swarmId: result.value.id } })

    return true
  }

  const hasImages = composed.images.length > 0

  const unavailable = agents.some(({ peer }) => {
    const status = setup.statuses?.[peer.harness]

    if (!Predicate.isTagged(status, "Usable")) return true
    const model = selectedModel(status.models, peer.model)

    return (
      (peer.model !== null && !model) ||
      (peer.effort !== null && !model?.efforts.includes(peer.effort))
    )
  })

  return (
    <ThreadFrame
      label="New swarm"
      heading={
        <h1 className="truncate font-medium">
          {busy ? (
            <output className="flex items-center gap-2">
              <LoaderCircle aria-hidden className="size-4 animate-spin" />
              Starting the swarm…
            </output>
          ) : (
            "New swarm"
          )}
        </h1>
      }
      details={null}
    >
      <DitherGlow className="absolute inset-0 -z-10" />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="my-auto py-5">
          <div className="flex flex-col items-center gap-2 px-6 pb-4 text-center">
            <h2 className="text-2xl font-semibold tracking-tight">What should we work on?</h2>
            <p className="text-sm text-muted-foreground">
              {setup.repository
                ? "Fresh agents share one local worktree and one conversation."
                : "Choose a local GitHub repository to share with the swarm."}
            </p>
          </div>
          <div inert={busy}>
            <MessageBox
              composed={submitted?.composed ?? composed}
              setComposed={setComposed}
              label="Shared objective"
              placeholder="Describe the work for everyone…"
              textOnly
              beam
              sendLabel="Start swarm"
              blocked={
                busy ||
                invalidLimit ||
                !setup.repository ||
                !setup.baseBranch ||
                hasImages ||
                unavailable
              }
              notice={
                unavailable && !setup.problem ? (
                  <p className="text-sm text-modified">
                    An agent or model is unavailable. Choose another or remove that agent.
                  </p>
                ) : (
                  hasImages && (
                    <p className="text-sm text-modified">
                      Remove the images to start a text-only swarm.
                    </p>
                  )
                )
              }
              problem={settledProblem(starting, "Couldn't start the swarm") ?? setup.problem}
              send={send}
              steer={null}
              recall={null}
              onStop={null}
              pickers={
                <>
                  <span className="mr-auto pl-1 text-xs text-muted-foreground">
                    {agents.length} {agents.length === 1 ? "agent" : "agents"}
                  </span>
                  <PermissionModePicker
                    modes={modes}
                    permissionMode={permissionMode}
                    onChange={(chosen) => setRoster({ agents, permissionMode: chosen })}
                  />
                </>
              }
            >
              <fieldset className="flex flex-wrap items-center gap-1 [&>button]:min-w-0">
                {mode}
                {setup.chips}
              </fieldset>
              <fieldset className="mt-1 flex min-w-0 flex-col gap-1 rounded-xl border bg-card/80 p-2">
                <legend className="sr-only">Starting agents</legend>
                {agents.map(({ key, peer }, index) => (
                  <fieldset
                    key={key}
                    className="flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5"
                  >
                    <legend className="sr-only">Agent {index + 1}</legend>
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-xs tabular-nums text-muted-foreground">
                      {index + 1}
                    </span>
                    <span className="min-w-0 flex-1 truncate pl-2 text-sm font-medium">
                      {harnessDefinitions[peer.harness].name}
                    </span>
                    <ModelPicker
                      {...peer}
                      placeKey={placeKey(localPlace)}
                      harnessChoice={{
                        options: setup.harnesses,
                        onChange: (harness) => edit(key, { harness, model: null, effort: null }),
                      }}
                      onChange={(choice) => edit(key, { ...peer, ...choice })}
                    />
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      type="button"
                      aria-label={`Remove agent ${index + 1}`}
                      disabled={agents.length === 1}
                      onClick={() => setAgents(agents.filter((row) => row.key !== key))}
                    >
                      <X aria-hidden />
                    </Button>
                  </fieldset>
                ))}
                <div className="flex flex-wrap items-center gap-2 border-t px-1 pt-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setAgents([...agents, agent(nextHarness(setup, agents))])}
                  >
                    <Plus aria-hidden /> Add agent
                  </Button>
                  <span className="ml-auto text-xs text-muted-foreground">
                    Agent 1 proposes the plan. Anyone can revise it.
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 border-t px-1 pt-2 text-xs text-muted-foreground">
                  <span>Recruitment</span>
                  <ChipSelect
                    label="Recruitment"
                    items={policies}
                    value={policy.mode}
                    onValueChange={(chosen) => setPolicy({ ...policy, mode: chosen })}
                  />
                  {policy.mode === "allow" && (
                    <label htmlFor="swarm-limit" className="flex items-center gap-2">
                      Total launch limit
                      <Input
                        id="swarm-limit"
                        className="w-20"
                        type="number"
                        min={agents.length}
                        value={policy.limit}
                        aria-invalid={invalidLimit}
                        onChange={(event) =>
                          setPolicy({ ...policy, limit: event.currentTarget.value })
                        }
                      />
                    </label>
                  )}
                  <p className={invalidLimit ? "text-destructive" : ""}>
                    {invalidLimit
                      ? "Enter a whole number that includes all starting agents."
                      : {
                          allow:
                            "Matching agents can start automatically. The limit includes starters and removed agents. Other launches need approval.",
                          fixed: "No one can add agents.",
                          ask: "Approve each proposed agent before it starts.",
                        }[policy.mode]}
                  </p>
                </div>
              </fieldset>
            </MessageBox>
          </div>
        </div>
      </div>
    </ThreadFrame>
  )
}
