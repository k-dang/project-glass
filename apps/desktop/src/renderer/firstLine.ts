export const firstLine = (text: string) => (text.trim().split("\n", 1)[0] ?? "").trim()

export const shortened = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text

const SHORT_LINE_LIMIT = 80

export const shortLine = (text: string) => shortened(firstLine(text), SHORT_LINE_LIMIT)
