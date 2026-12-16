import { Schema } from "effect"
import { createHash, randomBytes } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { setTimeout } from "node:timers/promises"

const USAGE = `Usage: node .agents/skills/verify-glass/scripts/outside-app.ts <token file> <mcp address> [<folder> <title>]

  Plays Probe, an app outside Glass. Without a folder it signs in, waits for the user's answer, and
  saves its token. With one it sends a Check-in on the folder since main and prints the answer.`

const REDIRECT = "http://127.0.0.1:53682/callback"

const decodeClient = Schema.decodeUnknownSync(Schema.Struct({ client_id: Schema.String }))

const decodeGrant = Schema.decodeUnknownSync(Schema.Struct({ access_token: Schema.String }))

const post = (url: string | URL, body: Schema.JsonObject, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })

const signIn = async (mcp: string, tokenFile: string) => {
  const registered = await post(new URL("/oauth/mcp/register", mcp), {
    client_name: "Probe",
    redirect_uris: [REDIRECT],
  })

  const { client_id } = decodeClient(await registered.json())
  const verifier = randomBytes(32).toString("base64url")
  const authorize = new URL("/oauth/mcp/authorize", mcp)

  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString()

  const page = await (await fetch(authorize)).text()
  const request = /request=([0-9a-f-]+)/.exec(page)?.[1]

  if (request === undefined) throw new Error("Glass asked no one to approve the sign-in")
  console.log("Waiting for approval")

  const decide = () =>
    fetch(new URL(`/oauth/mcp/decision?request=${request}`, mcp), { redirect: "manual" })

  let decision = await decide()

  while (decision.status === 200) {
    await setTimeout(1000)
    decision = await decide()
  }

  const answer = new URL(decision.headers.get("location") ?? "").searchParams
  const code = answer.get("code")

  if (code === null) return console.log(answer.get("error"))

  const granted = await fetch(new URL("/oauth/mcp/token", mcp), {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id,
      code_verifier: verifier,
      resource: mcp,
    }),
  })

  writeFileSync(tokenFile, decodeGrant(await granted.json()).access_token)
  console.log("Connected")
}

const checkIn = async (mcp: string, tokenFile: string, folder: string, title: string) => {
  const headers = {
    authorization: `Bearer ${readFileSync(tokenFile, "utf8")}`,
    accept: "application/json, text/event-stream",
  }

  const opened = await post(
    mcp,
    {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "Probe", version: "1" },
      },
    },
    headers,
  )

  if (!opened.ok) return console.log(`Refused: ${opened.status}`)

  const session = { ...headers, "mcp-session-id": opened.headers.get("mcp-session-id") ?? "" }
  await post(mcp, { jsonrpc: "2.0", method: "notifications/initialized" }, session)

  const answered = await post(
    mcp,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "request_input",
        arguments: {
          type: "review",
          blocking: true,
          folder: resolve(folder),
          baseRef: "main",
          title,
          message: "Adds a third line.",
        },
      },
    },
    session,
  )

  console.log(await answered.text())
}

const [tokenFile, mcp, folder, title] = process.argv.slice(2)

if (
  tokenFile === undefined ||
  mcp === undefined ||
  (folder === undefined) !== (title === undefined)
) {
  console.error(USAGE)
  process.exitCode = 1
} else if (folder === undefined || title === undefined) await signIn(mcp, tokenFile)
else await checkIn(mcp, tokenFile, folder, title)
