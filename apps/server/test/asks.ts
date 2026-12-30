import { LeadAsks } from "@glass/contracts"

export const asks = (ask: string, options?: ReadonlyArray<string>) =>
  LeadAsks.make({
    decision: {
      questions: [{ ask, ...(options && { options: options.map((label) => ({ label })) }) }],
    },
  })
