import { Schema } from "effect"
import { existsSync, readFileSync } from "node:fs"
import { removeFolder as removeWithRetries } from "../src/removeFolder.ts"
import { join } from "node:path"
import {
  HOST_TOKEN_HEADER,
  hostRecordPath,
  RecordedHost,
  SHUTDOWN_PATH,
} from "../src/agentHost/hostAddress.ts"
import { placeholderBranch } from "../src/ThreadNames.ts"

export const stopAgentHost = async (home: string) => {
  const record = hostRecordPath(join(home, ".project-glass"))

  if (!existsSync(record)) return

  const { port, token } = Schema.decodeUnknownSync(RecordedHost)(readFileSync(record, "utf8"))

  await fetch(`http://127.0.0.1:${port}${SHUTDOWN_PATH}`, {
    method: "POST",
    headers: { [HOST_TOKEN_HEADER]: token },
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined)
}

export const removeFolder = (folder: string) => removeWithRetries(folder, 20)

export const removeGlassHome = async (home: string) => {
  await stopAgentHost(home)
  await removeFolder(home)
}

export const localWorktree = (
  home: string,
  { owner, repo }: { readonly owner: string; readonly repo: string },
  threadId: string,
) => join(home, ".project-glass", "worktrees", owner, repo, placeholderBranch(threadId))
