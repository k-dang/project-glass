import {
  type CodeToTokensWithThemesOptions,
  createHighlighterCore,
  type LanguageInput,
} from "shiki/core"
import { createJavaScriptRegexEngine } from "shiki/engine/javascript"
import { grammarName } from "./highlightLanguages"

export type HighlightRequest =
  | { readonly id: number; readonly kind: "load"; readonly language: string }
  | {
      readonly id: number
      readonly kind: "highlight"
      readonly language: string
      readonly code: string
    }

const languages = new Map<string, LanguageInput>([
  ["bash", () => import("shiki/langs/shellscript.mjs")],
  ["css", () => import("shiki/langs/css.mjs")],
  ["diff", () => import("shiki/langs/diff.mjs")],
  ["html", () => import("shiki/langs/html.mjs")],
  ["javascript", () => import("shiki/langs/javascript.mjs")],
  ["json", () => import("shiki/langs/json.mjs")],
  ["jsx", () => import("shiki/langs/jsx.mjs")],
  ["markdown", () => import("shiki/langs/markdown.mjs")],
  ["python", () => import("shiki/langs/python.mjs")],
  ["sql", () => import("shiki/langs/sql.mjs")],
  ["tsx", () => import("shiki/langs/tsx.mjs")],
  ["typescript", () => import("shiki/langs/typescript.mjs")],
  ["yaml", () => import("shiki/langs/yaml.mjs")],
])

let shiki: ReturnType<typeof createHighlighterCore> | undefined

const getShiki = () =>
  (shiki ??= createHighlighterCore({
    themes: [import("shiki/themes/github-light.mjs"), import("shiki/themes/github-dark.mjs")],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  }))

type Shiki = Awaited<ReturnType<typeof createHighlighterCore>>

export type HighlightToken = {
  readonly content: string
  readonly light?: string
  readonly dark?: string
}

export type HighlightedCode = {
  readonly lines: ReadonlyArray<ReadonlyArray<HighlightToken>>
}

export async function loadLanguage(language: string) {
  const lang = grammarName(language)
  const grammar = languages.get(lang)

  if (grammar === undefined) {
    return false
  }

  const highlighter = await getShiki()

  if (!highlighter.getLoadedLanguages().includes(lang)) {
    await highlighter.loadLanguage(grammar)
  }

  return true
}

export async function highlightCode(
  language: string,
  code: string,
): Promise<HighlightedCode | null> {
  if (!(await loadLanguage(language))) {
    return null
  }

  const lang = grammarName(language)
  const highlighter = await getShiki()

  return tokensFor(highlighter, lang, code)
}

function tokensFor(highlighter: Shiki, lang: string, code: string) {
  const options: CodeToTokensWithThemesOptions = {
    lang,
    themes: { light: "github-light", dark: "github-dark" },
  }

  const tokens = highlighter.codeToTokensWithThemes(code, options)

  return {
    lines: tokens.map((line) => line.map(tokenFrom)),
  }
}

function tokenFrom(token: {
  content: string
  variants: { light?: { color?: string }; dark?: { color?: string } }
}): HighlightToken {
  const light = token.variants.light?.color
  const dark = token.variants.dark?.color

  if (light !== undefined && dark !== undefined) {
    return { content: token.content, light, dark }
  }

  if (light !== undefined) {
    return { content: token.content, light }
  }

  if (dark !== undefined) {
    return { content: token.content, dark }
  }

  return { content: token.content }
}
