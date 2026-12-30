// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vite-plus/test"
import { ConfirmationDialog } from "./ConfirmationDialog"
import { InBackground } from "./inBackground"

afterEach(cleanup)

const asking = (background: boolean) => (
  <InBackground value={background}>
    <ConfirmationDialog
      open
      title="Remove Greeter?"
      description="Its saved Threads and Notes go with it."
      confirmLabel="Remove Lead"
      onConfirm={() => {}}
      onCancel={() => {}}
    />
  </InBackground>
)

it("hides while its Thread is in the background and shows again when it comes back", async () => {
  const { rerender } = render(asking(false))
  await screen.findByRole("alertdialog", { name: "Remove Greeter?" })

  rerender(asking(true))
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())

  rerender(asking(false))
  expect(await screen.findByRole("alertdialog", { name: "Remove Greeter?" })).toBeTruthy()
})
