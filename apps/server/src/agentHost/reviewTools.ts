import {
  acceptedCallInput,
  Hotspot,
  LowAttentionFile,
  SUGGEST_DRAFT_TOOL,
  SuggestedDraft,
} from "@glass/contracts"
import { Schema } from "effect"
import { hostTool } from "./hostTool"
import type { ReviewBrief } from "./protocol"

export const SUBMIT_REVIEW_TOOL = "submit_review"

const AgentReviewAnswer = Schema.Struct({
  markdown: Schema.Trim.check(Schema.isNonEmpty()),
  hotspots: Schema.Array(Hotspot),
  lowAttention: Schema.Array(LowAttentionFile),
})

export type AgentReviewAnswer = typeof AgentReviewAnswer.Type

export const acceptedReviewOf = acceptedCallInput(SUBMIT_REVIEW_TOOL, AgentReviewAnswer)

export const submitReview = hostTool({
  name: SUBMIT_REVIEW_TOOL,
  label: "Submit review",
  description:
    "Hand in your Agent review. Glass refuses one that doesn't fit, saying why, so you can fix it and call again.",
  input: AgentReviewAnswer,
  descriptions: {
    markdown: "The review in Markdown.",
    hotspots: "The places the reviewer should read most closely, most important first.",
    lowAttention:
      "The changed files that need little attention, such as generated code, wiring, renames, version bumps, and docs that only describe the change. Leave out every file a hotspot is about.",
  },
  reply: () => ({ accepted: true, text: "Glass has your Agent review. End your Turn now." }),
})

export const suggestDraft = (diffLines: ReviewBrief["diffLines"]) =>
  hostTool({
    name: SUGGEST_DRAFT_TOOL,
    label: "Suggest draft",
    description:
      "Propose a comment for the PR's author on one line of the diff, for the reviewer to edit and add as a Draft. Glass refuses a line outside the diff's hunks.",
    input: SuggestedDraft,
    descriptions: {
      path: "The file's path relative to the checkout root.",
      side: 'Either "new", for a line of the PR\'s head, or "old", for a line only in its base.',
      line: "The line's number on that side.",
      body: "The comment in GitHub Markdown, written to the PR's author in the reviewer's voice.",
    },
    reply: ({ path, line, side }) =>
      Object.hasOwn(diffLines[side], path) && diffLines[side][path]?.includes(line) === true
        ? { accepted: true, text: "Glass shows this Suggested draft to the reviewer." }
        : {
            accepted: false,
            text: `${path} line ${line} on the ${side} side is not a line of the diff, so it can't be a Suggested draft. Place it on a line inside the diff's hunks, or put the comment in your answer.`,
          },
  })

export const reviewTools = (diffLines: ReviewBrief["diffLines"]) => [
  submitReview,
  suggestDraft(diffLines),
]
