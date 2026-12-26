export const firstLine = (text: string) => (text.trim().split("\n", 1)[0] ?? "").trim()

const SHORT_LINE_LIMIT = 80

export const shortLine = (text: string) => {
  const line = firstLine(text)

  return line.length > SHORT_LINE_LIMIT ? `${line.slice(0, SHORT_LINE_LIMIT - 1).trimEnd()}…` : line
}
