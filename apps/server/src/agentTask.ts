import type { EngineSettings } from "@glass/contracts"
import { Effect, type JsonSchema, Schema } from "effect"
import { type AgentFailure, agentFailure } from "./agentFailure"
import type { AgentTools } from "./agentTools"
import { warn } from "./diagnosticLog"

export interface AgentTask<A> {
  readonly subject: string
  readonly instructions: string
  readonly prompt: string
  readonly answer: Schema.Decoder<A>
  readonly tools: AgentTools
  readonly checkout: string
}

export interface PlacedTask<A> extends AgentTask<A> {
  readonly workingDirectory: string
}

export type Invoke = <A>(task: PlacedTask<A>) => Effect.Effect<A, AgentFailure>

const answerSchema = (answer: Schema.Decoder<unknown>): JsonSchema.JsonSchema => {
  const document = Schema.toJsonSchemaDocument(answer)

  return { ...document.schema, $defs: document.definitions }
}

export const schemaText = (task: AgentTask<unknown>) => JSON.stringify(answerSchema(task.answer))

export const withSchema = (prompt: string, schema: string) =>
  `${prompt}\n\nOutput JSON Schema:\n${schema}`

export const unusableFailure =
  (name: string, subject: string, engine: EngineSettings) => (why: string, cause?: unknown) =>
    warn(`${name} returned an unusable ${subject}: ${why}`, cause).pipe(
      Effect.andThen(
        Effect.fail(
          agentFailure(
            "unusable-output",
            `${name} returned an unusable ${subject}. Try again.`,
            engine,
          ),
        ),
      ),
    )

export const startFailure = (name: string, missing: boolean) =>
  agentFailure(
    missing ? "not-installed" : "not-ready",
    missing ? `${name} is not installed.` : `${name} could not start. Check its installation.`,
  )
