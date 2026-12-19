export const withoutClaude = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC)/i.test(name)),
  )
