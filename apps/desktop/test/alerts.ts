import type { ByRoleOptions } from "@testing-library/react"

// WARNING: ui-sdk keeps an empty role="alert" announcer on any page with a toast region.
export const shownAlert = {
  name: (_name: string, element: Element) => !element.hasAttribute("data-ui-sdk-announcer"),
} satisfies ByRoleOptions
