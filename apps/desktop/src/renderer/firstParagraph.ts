import { Lexer, type Token } from "marked"

const wordsOf = (tokens: ReadonlyArray<Token>): string =>
  tokens
    .map((token) => {
      if ("tokens" in token && token.tokens !== undefined) return wordsOf(token.tokens)

      return "text" in token ? token.text : " "
    })
    .join("")

export const firstParagraph = (markdown: string) => {
  const paragraph = new Lexer().lex(markdown).find(({ type }) => type === "paragraph")

  return paragraph === undefined ? "" : wordsOf([paragraph]).replaceAll(/\s+/g, " ").trim()
}
