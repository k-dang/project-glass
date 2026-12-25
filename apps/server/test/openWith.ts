import { type Checks, PullRequestOpen } from "@glass/contracts"

export const openWith = (checks: Checks, head = "h1") =>
  PullRequestOpen.make({
    head,
    checks,
    isDraft: false,
    mergeConflict: false,
    changesRequested: false,
  })
