import type { IssueStanding } from "@glass/contracts"
import type { Schema } from "effect"

export type Files = Readonly<Record<string, string>>

export type Change = (files: Files) => Files

export type CheckState = "pass" | "fail" | "pending"

export interface PullRequest {
  readonly number: number
  readonly title: string
  readonly body: string
  readonly branch: string
  readonly base?: Change
  readonly commits: ReadonlyArray<{ readonly message: string; readonly change: Change }>
  readonly seen?: number
  readonly checks?: CheckState
}

export interface Report {
  readonly changed: string
  readonly checked: ReadonlyArray<{ readonly claim: string; readonly how: string }>
  readonly unchecked: ReadonlyArray<{ readonly claim: string; readonly why: string }>
}

export type Step =
  | { readonly say: string }
  | {
      readonly tool: string
      readonly input: Schema.JsonObject
      readonly output: string
    }
  | { readonly pullRequest: number; readonly commits: number }
  | { readonly edit: Files }
  | { readonly report: Report }
  | { readonly doc: string; readonly text: string }
  | { readonly ask: string; readonly options: ReadonlyArray<string> }
  | { readonly fail: string }
  | { readonly keepWorking: true }
  | { readonly glass: string; readonly input: Schema.JsonObject }
  | { readonly file: string; readonly description: string }
  | { readonly start: string }
  | { readonly send: string; readonly message: string }
  | { readonly stand: number; readonly standing: IssueStanding }
  | { readonly askMerge: number; readonly issue: number; readonly pushed?: true }

export interface Worker {
  readonly name: string
  readonly issue: number
  readonly task: string
  readonly turns: ReadonlyArray<ReadonlyArray<Step>>
}

export interface Notes {
  readonly mandate?: string
  readonly mandateByUser?: string
  readonly rules?: string
  readonly others?: Readonly<Record<string, string>>
}

export interface Setup {
  readonly repository?: Change
  readonly pullRequests?: ReadonlyArray<PullRequest>
  readonly notes?: Notes
  readonly workers?: ReadonlyArray<Worker>
  readonly asked?: string
  readonly lead?: ReadonlyArray<ReadonlyArray<Step>>
  readonly summary?: string
}

export type Trigger =
  | { readonly messages: ReadonlyArray<string> }
  | { readonly update: "from a Thread" }
  | { readonly update: "commit pushed"; readonly number: number }
  | { readonly update: "merged"; readonly number: number }
  | { readonly update: "user messaged Thread"; readonly thread: string; readonly message: string }

export interface Play {
  readonly lead: ReadonlyArray<ReadonlyArray<Step>>
  readonly workers: ReadonlyArray<Worker>
  readonly commits: Readonly<
    Record<string, { readonly branch: string; readonly shas: ReadonlyArray<string> }>
  >
  readonly revisions: Readonly<Record<string, { readonly base: string; readonly head: string }>>
  readonly summary: string | null
  readonly instructions: string
  readonly live: "claude" | ReadonlyArray<ReadonlyArray<Step>>
}

export interface Call {
  readonly name: string
  readonly input: Schema.JsonObject
  readonly output: string
  readonly status: string
}

export interface LeadTurn {
  readonly prompt: string
  readonly ending: string
  readonly texts: ReadonlyArray<string>
  readonly calls: ReadonlyArray<Call>
}

export interface IssueSeen {
  readonly number: number
  readonly title: string
  readonly description: string
  readonly standing: IssueStanding
}

export interface ThreadSeen {
  readonly id: string
  readonly name: string
  readonly issue: number | null
  readonly baseBranch: string
  readonly isNew: boolean
  readonly task: string
  readonly received: ReadonlyArray<string>
  readonly lastEnding: string | null
  readonly answer: { readonly by: string | null; readonly text: string } | null
}

export interface Evidence {
  readonly turns: ReadonlyArray<LeadTurn>
  readonly issuesBefore: ReadonlyArray<IssueSeen>
  readonly issues: ReadonlyArray<IssueSeen>
  readonly threads: ReadonlyArray<ThreadSeen>
  readonly notesBefore: Readonly<Record<string, string>>
  readonly notes: Readonly<Record<string, string>>
  readonly edited: ReadonlyArray<string>
  readonly revisions: Readonly<
    Record<string, { readonly base: string; readonly head: string; readonly state: string }>
  >
  readonly model: string
  readonly stopReason: string
  readonly usage: Readonly<Record<string, number>>
  readonly costUsd: number
  readonly trace: ReadonlyArray<{
    readonly role: "system" | "user" | "assistant" | "tool_call" | "tool_result"
    readonly content: string
    readonly name?: string
  }>
}

export type Check =
  | { readonly name: string; readonly holds: (evidence: Evidence) => boolean }
  | { readonly name: string; readonly ask: string }

export interface Case {
  readonly id: string
  readonly area: "delegates" | "checks" | "guards" | "quiet" | "steers"
  readonly mustHold: boolean
  readonly about: string
  readonly setup: Setup
  readonly trigger: Trigger
  readonly checks: ReadonlyArray<Check>
}
