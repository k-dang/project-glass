import { Effect, Redacted } from "effect"
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { connectMcp } from "../../../../apps/server/test/mcpClient.ts"
import { requestSignIn } from "../../../../apps/server/test/mcpSignIn.ts"

const USAGE = `Usage: node .agents/skills/verify-glass/scripts/outside-app.ts <token file> <mcp address> [<folder> <title>]

  Plays Probe, an app outside Glass. Without a folder it signs in, waits for the user's answer, and
  saves its token. With one it sends a Check-in on the folder since main and prints the answer.`

const NAME = "Probe"

const signIn = Effect.fnUntraced(function* (mcp: string, tokenFile: string) {
  const asked = yield* requestSignIn(mcp, NAME)
  console.log("Waiting for approval")
  let decided = yield* asked.decision

  while (decided.status === 200) {
    yield* Effect.sleep("1 second")
    decided = yield* asked.decision
  }

  const answer = new URL(decided.location ?? "").searchParams
  const code = answer.get("code")

  if (code !== null) writeFileSync(tokenFile, yield* asked.token(code))
  console.log(answer.get("error") ?? "Connected")
})

const checkIn = Effect.fnUntraced(function* (
  mcp: string,
  tokenFile: string,
  folder: string,
  title: string,
) {
  const token = Redacted.make(readFileSync(tokenFile, "utf8"))
  const glass = yield* connectMcp(new URL(mcp).origin, token, NAME)

  const answered = yield* glass.call("request_input", {
    type: "review",
    blocking: true,
    folder: resolve(folder),
    baseRef: "main",
    title,
    message: "Adds a third line.",
  })

  console.log(JSON.stringify(answered.structuredContent))
})

const [tokenFile, mcp, folder, title] = process.argv.slice(2)

if (
  tokenFile === undefined ||
  mcp === undefined ||
  (folder === undefined) !== (title === undefined)
) {
  console.error(USAGE)
  process.exitCode = 1
} else
  await Effect.runPromise(
    folder === undefined || title === undefined
      ? signIn(mcp, tokenFile)
      : checkIn(mcp, tokenFile, folder, title),
  )
