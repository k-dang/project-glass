import { readFileSync } from "node:fs"
import type { ReviewBrief } from "./protocol"
import { reviewTools } from "./reviewTools"
import type { ToolInput } from "./toolCalls"

interface PiExtensionApi {
  registerTool(tool: {
    name: string
    label: string
    description: string
    parameters: object
    execute: (
      toolCallId: string,
      params: ToolInput,
    ) => Promise<{ content: ReadonlyArray<{ type: "text"; text: string }>; details: undefined }>
  }): void
}

export const PI_DIFF_LINES = "GLASS_DIFF_LINES"

export default function piReviewTools(pi: PiExtensionApi) {
  const diffLines: ReviewBrief["diffLines"] = JSON.parse(
    readFileSync(process.env[PI_DIFF_LINES] ?? "", "utf8"),
  )

  for (const { reply, ...tool } of reviewTools(diffLines))
    pi.registerTool({
      ...tool,
      execute: async (_toolCallId, params) => {
        const { accepted, text } = reply(params)

        if (!accepted) throw new Error(text)

        return { content: [{ type: "text", text }], details: undefined }
      },
    })
}
