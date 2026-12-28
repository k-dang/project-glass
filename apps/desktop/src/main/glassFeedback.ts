import type { GlassFeedbackDetails } from "@glass/contracts/desktop"
import { glassFeedbackFile } from "@glass/contracts/glassFeedback"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

interface Capture {
  readonly screenshot: Buffer
  readonly glassCommit: string
  readonly now: Date
}

export const glassFeedbackWriter = (directory: string) => {
  let held: Capture | null = null

  return {
    record: (capture: Capture) => {
      held = capture
    },

    finish: async ({ note, subject }: GlassFeedbackDetails): Promise<string> => {
      if (held === null) throw new Error("No recorded feedback to save")

      const { screenshot, glassCommit, now } = held
      held = null

      const { name, text } = glassFeedbackFile(now, note.trim(), { glassCommit, ...subject })
      const file = join(directory, `${name}.md`)

      await mkdir(directory, { recursive: true })
      await writeFile(file, text, { flag: "wx" })
      await writeFile(join(directory, `${name}.png`), screenshot)

      return file
    },
  }
}
