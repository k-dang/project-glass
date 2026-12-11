import type { DialogOpenChangeDetails } from "@ui-sdk/react/dialog"

export const refusedHeldEscape = (details: DialogOpenChangeDetails) => {
  const refused = details.reason === "escape-key" && details.event?.repeat === true

  if (refused) details.cancel()

  return refused
}
