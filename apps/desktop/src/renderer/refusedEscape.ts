import type { DialogOpenChangeDetails } from "@ui-sdk/react/dialog"

export const refusedEscape = (details: DialogOpenChangeDetails) => {
  const refused =
    details.reason === "escape-key" &&
    details.event !== undefined &&
    (details.event.isComposing || details.event.repeat)

  if (refused) details.cancel()

  return refused
}
