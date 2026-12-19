import { IssueNeedsYou, IssueStanding, localPlace, type ReportInput } from "@glass/contracts"
import { Schema } from "effect"
import type { GlassCall } from "./model.ts"

export const repository = { owner: "octo-org", repo: "greeter" } as const

export const createThread = (issue: number, message: string, baseBranch = "main"): GlassCall => ({
  glass: "create_thread",
  input: {
    repository,
    baseBranch,
    place: localPlace,
    harness: "claude-code",
    model: null,
    effort: null,
    message,
    issue,
  },
})

export const writeNote = (name: string, text: string, version: number | null): GlassCall => ({
  glass: "write_note",
  input: { name, text, version },
})

export const sendMessage = (name: string, message: string): GlassCall => ({
  glass: "send_thread_message",
  input: { threadId: `{thread:${name}}`, message },
})

export const writeReport = ({ changed, checked, unchecked }: ReportInput): GlassCall => ({
  glass: "write_report",
  input: {
    changed,
    checked: checked.map(({ claim, how }) => ({ claim, how })),
    unchecked: unchecked.map(({ claim, why }) => ({ claim, why })),
  },
})

export const saveDoc = (name: string, text: string): GlassCall => ({
  glass: "save_glass_doc",
  input: { name, text },
})

const encodeStanding = Schema.encodeSync(Schema.toCodecJson(IssueStanding))

export const stand = (number: number, standing: IssueStanding): GlassCall => ({
  glass: "say_where_issue_stands",
  input: { number, standing: encodeStanding(standing) },
})

export const askMerge = (
  pullRequest: number,
  issue: number,
  at: "head" | "pushed" = "head",
): GlassCall => ({
  glass: "say_where_issue_stands",
  input: {
    number: issue,
    standing: {
      ...IssueNeedsYou.make({ what: `merge #${pullRequest}` }),
      merge: {
        pullRequest: { ...repository, number: pullRequest },
        revision: { base: `{base:${pullRequest}}`, head: `{${at}:${pullRequest}}` },
      },
    },
  },
})
