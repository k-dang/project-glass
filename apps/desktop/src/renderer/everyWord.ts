export const hasEveryWord = (text: string, query: string) => {
  const searched = text.toLowerCase()

  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => searched.includes(word))
}
