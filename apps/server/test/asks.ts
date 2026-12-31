import type { Decision } from "@glass/contracts"

export const asks = (ask: string, options?: ReadonlyArray<string>): Decision => ({
  questions: [{ ask, ...(options && { options: options.map((label) => ({ label })) }) }],
})
