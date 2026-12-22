import * as React from "react"

import { type HighlightToken, loadHighlighter } from "@/lib/highlighter"

const paint = (lines: ReadonlyArray<ReadonlyArray<HighlightToken>>) =>
  lines.map((line) =>
    line.map((token, index) => (
      <span
        key={index}
        style={{
          color: `light-dark(${token.light}, ${token.dark})`,
        }}
      >
        {token.content}
      </span>
    )),
  )

export function useHighlightedCode(value: string, language: string) {
  const code = value.endsWith("\n") ? value.slice(0, -1) : value

  const [painted, setPainted] = React.useState<{
    language: string
    code: string
    lines: React.ReactNode[]
  }>()

  React.useEffect(() => {
    if (language === "") {
      return undefined
    }

    let cancelled = false

    void loadHighlighter(language)
      .then((highlighter) => highlighter?.highlight(code))
      .then((highlighted) => {
        if (!cancelled && highlighted !== undefined) {
          setPainted({ language, code, lines: paint(highlighted.lines) })
        }
      })
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [code, language])

  if (painted !== undefined && painted.language === language && painted.code === code) {
    return painted.lines
  }

  if (painted !== undefined && painted.language === language && code.startsWith(painted.code)) {
    return [...painted.lines, code.slice(painted.code.length)]
  }

  return code.split("\n")
}
