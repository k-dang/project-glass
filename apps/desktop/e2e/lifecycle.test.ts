import { VIEWER } from "../../server/test/fakePullRequest"
import { expect, openPullRequest, test } from "./glass"

// Flaky: Timed out waiting for the reconnecting message to disappear in the full end-to-end run, then passed alone.
test.skip("restarts a crashed backend and works again", async ({ app, github, window }) => {
  const pr = github.seedPullRequest({
    base: { sha: "b0", files: {} },
    head: { sha: "h1", files: {} },
  })

  await expect(window.getByRole("button", { name: new RegExp(`^@${VIEWER.login}`) })).toBeVisible()

  const backend = await app.evaluate(({ app: electron }) => {
    const metric = electron.getAppMetrics().find(({ name }) => name === "Glass backend")

    if (metric === undefined) throw new Error("The backend process isn't running")

    return metric.pid
  })

  process.kill(backend, "SIGKILL")

  const reconnecting = window.getByText("Reconnecting to Glass's backend…")
  await expect(reconnecting).toBeVisible()
  await expect(reconnecting).toBeHidden()

  await openPullRequest(window, pr)
})
