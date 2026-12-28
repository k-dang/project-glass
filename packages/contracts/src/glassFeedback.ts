import type { GlassFeedbackSubject } from "./desktop"

export const GLASS_FEEDBACK_FOLDER = "feedback"

const pad = (value: number) => String(value).padStart(2, "0")

const stampOf = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-` +
  `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`

const SLUG_LENGTH = 48

const slugOf = (note: string) => {
  const words = (note.split("\n")[0] ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "")

  let slug = ""

  for (const word of words) {
    const next = slug === "" ? word : `${slug}-${word}`

    if (next.length > SLUG_LENGTH) break

    slug = next
  }

  return slug
}

type GlassFeedbackFacts =
  | (GlassFeedbackSubject & { readonly glassCommit: string })
  | { readonly from: Readonly<Record<string, string | null>> }

export const glassFeedbackFile = (recordedAt: Date, note: string, facts: GlassFeedbackFacts) => {
  const details = JSON.stringify({ recordedAt: recordedAt.toISOString(), ...facts }, null, 2)

  return {
    name: [stampOf(recordedAt), slugOf(note)].filter((part) => part !== "").join("-"),
    text: `${note}\n\n\`\`\`json\n${details}\n\`\`\`\n`.trimStart(),
  }
}
