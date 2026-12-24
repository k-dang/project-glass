import { type Checks, PullRequestOpen } from "@glass/contracts"

export const openWith = (checks: Checks) =>
  PullRequestOpen.make({ checks, isDraft: false, mergeConflict: false, changesRequested: false })
