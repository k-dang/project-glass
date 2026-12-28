import { Schema } from "effect"
import { readFile } from "node:fs/promises"
import { removeFolder as removeWithRetries } from "../src/removeFolder.ts"
import { join } from "node:path"
import {
  HOST_TOKEN_HEADER,
  hostRecordPath,
  RecordedHost,
  SHUTDOWN_PATH,
} from "../src/agentHost/hostAddress.ts"

export const shutDownHost = ({ port, token }: Pick<RecordedHost, "port" | "token">) =>
  fetch(`http://127.0.0.1:${port}${SHUTDOWN_PATH}`, {
    method: "POST",
    headers: { [HOST_TOKEN_HEADER]: token },
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined)

export const stopAgentHost = async (home: string) => {
  const recorded = await readFile(hostRecordPath(join(home, ".project-glass")), "utf8").catch(
    () => null,
  )

  if (recorded !== null) await shutDownHost(Schema.decodeUnknownSync(RecordedHost)(recorded))
}

export const removeFolder = (folder: string) => removeWithRetries(folder, 20)

export const removeGlassHome = async (home: string) => {
  await stopAgentHost(home)
  await removeFolder(home)
}
