const languages = new Set([
  "bash",
  "css",
  "diff",
  "html",
  "javascript",
  "json",
  "jsx",
  "markdown",
  "python",
  "sql",
  "tsx",
  "typescript",
  "yaml",
])

const aliases = new Map([
  ["js", "javascript"],
  ["md", "markdown"],
  ["py", "python"],
  ["sh", "bash"],
  ["shell", "bash"],
  ["shellscript", "bash"],
  ["ts", "typescript"],
  ["yml", "yaml"],
  ["zsh", "bash"],
])

export const grammarName = (language: string) => {
  const name = language.toLowerCase()

  return aliases.get(name) ?? name
}

export const knownLanguage = (language: string) => languages.has(grammarName(language))
