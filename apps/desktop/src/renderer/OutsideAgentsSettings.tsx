import { useAtomSet, useAtomValue } from "@effect/atom-react"
import type { OutsideAgent } from "@glass/contracts"
import { DateTime } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Button } from "@/components/ui/button"
import { Backend, backendRuntime, watchBackend } from "./backend"
import { copyText } from "./clipboard"
import { problemOf, settledProblem, streamProblem } from "./problems"
import {
  SettingAlert,
  SettingEmpty,
  SettingLoading,
  SettingRow,
  SettingsGroup,
  SettingsPage,
} from "./SettingsPage"

const endpointAtom = backendRuntime
  .atom(Backend.use((backend) => backend.GetMcpEndpoint()))
  .pipe(Atom.keepAlive)

const agentsAtom = watchBackend((backend) => backend.WatchOutsideAgents())

const revokeAtom = backendRuntime.fn((id: string) =>
  Backend.use((backend) => backend.RevokeOutsideAgent({ id })),
)

const connectedUntil = (agent: OutsideAgent) => DateTime.formatIsoDateUtc(agent.expiresAt)

export function OutsideAgentsSettings() {
  const endpoint = useAtomValue(endpointAtom)
  const agents = useAtomValue(agentsAtom)
  const revoke = useAtomValue(revokeAtom)
  const disconnect = useAtomSet(revokeAtom)
  const problem = settledProblem(revoke)

  return (
    <SettingsPage section="outside-agents">
      <SettingsGroup>
        {AsyncResult.builder(endpoint)
          .onInitialOrWaiting(() => <SettingLoading>Loading the MCP address…</SettingLoading>)
          .onFailure((cause) => <SettingAlert problem={problemOf(cause)} />)
          .onSuccess(({ url }) => (
            <SettingRow
              setting="mcp-address"
              description={<code className="text-xs break-all">{url}</code>}
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Copy MCP address"
                onClick={() => void copyText(url, "Copied the MCP address")}
              >
                Copy
              </Button>
            </SettingRow>
          ))
          .render()}
      </SettingsGroup>
      <SettingsGroup title="Connected">
        {AsyncResult.builder(agents)
          .onInitial(() => <SettingLoading>Loading outside agents…</SettingLoading>)
          .onFailure((cause) => <SettingAlert problem={streamProblem(cause)} />)
          .onSuccess((connected) =>
            connected.length === 0 ? (
              <SettingEmpty>No outside agents are connected.</SettingEmpty>
            ) : (
              <ul className="divide-y">
                {connected.map((agent) => (
                  <li key={agent.id}>
                    <SettingRow
                      label={agent.name}
                      description={`Connected until ${connectedUntil(agent)}`}
                    >
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-label={`Disconnect ${agent.name}`}
                        disabled={revoke.waiting}
                        onClick={() => disconnect(agent.id)}
                      >
                        Disconnect
                      </Button>
                    </SettingRow>
                  </li>
                ))}
              </ul>
            ),
          )
          .render()}
        {problem !== null && <SettingAlert problem={problem} />}
      </SettingsGroup>
    </SettingsPage>
  )
}
