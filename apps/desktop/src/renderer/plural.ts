export const plural = (count: number, noun: string, nouns = `${noun}s`) =>
  `${count} ${count === 1 ? noun : nouns}`

export const counted = (count: number, noun: string, nouns?: string) =>
  count === 0 ? null : plural(count, noun, nouns)
