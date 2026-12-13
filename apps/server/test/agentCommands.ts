import { type AgentHarness, agentHarnesses } from "@glass/plugin"
import { Schema } from "effect"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const decodeSettings = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject))

export type Commands = Readonly<Partial<Record<AgentHarness, string>>>

export const writeAgentCommands = (dataDirectory: string, commands?: Commands) => {
  const settings = join(dataDirectory, "settings.json")
  const saved = existsSync(settings) ? decodeSettings(readFileSync(settings, "utf8")) : {}
  const { harnesses: _harnesses, ...rest } = saved

  const harnesses =
    commands === undefined
      ? {}
      : {
          harnesses: Object.fromEntries(
            agentHarnesses.map((harness) => {
              const command = commands[harness]

              return [
                harness,
                command === undefined ? { enabled: false } : { enabled: true, command },
              ]
            }),
          ),
        }

  mkdirSync(dataDirectory, { recursive: true })
  writeFileSync(settings, JSON.stringify({ ...rest, ...harnesses }, null, 2))
}
