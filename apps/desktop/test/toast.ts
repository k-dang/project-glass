import { screen, within } from "@testing-library/react"

export const findToast = async (name: string | RegExp) =>
  within(await screen.findByRole("region", { name: "Notifications" })).findByRole("listitem", {
    name,
  })
