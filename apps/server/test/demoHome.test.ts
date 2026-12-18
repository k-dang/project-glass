import { assert, it } from "@effect/vitest"
import { spawn } from "node:child_process"
import { once } from "node:events"

it("stops demo services on disconnect until verification takes ownership", async () => {
  const helper = new URL("./demoHome.ts", import.meta.url)

  const script = `
    import { followLauncher } from "${helper.href}"
    const { incoming } = followLauncher()
    process.once("disconnect", () => process.exit(42))
    process.send("ready")
    process.send(await incoming)
  `

  for (const registered of [false, true]) {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      windowsHide: true,
    })

    const exited = once(child, "exit")
    const receive = async () => (await Promise.race([once(child, "message"), exited]))[0]

    try {
      assert.strictEqual(await receive(), "ready")

      if (registered) {
        const reply = receive()
        child.send("registered")
        child.send("endpoint")
        assert.strictEqual(await reply, "endpoint")
      }

      child.disconnect()
      assert.strictEqual((await exited)[0], registered ? 42 : 0)
    } finally {
      if (child.exitCode === null) child.kill()
    }
  }
})
