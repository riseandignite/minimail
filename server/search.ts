const WORD = /[\p{L}\p{N}]+/gu

export const words = (text: string): string[] => text.toLowerCase().match(WORD) ?? []

export const isPlainQuery = (query: string): boolean =>
  words(query).length > 0 && !/[:"()]|(^|\s)-|\bOR\b/.test(query)

export const matchesQuery = (texts: readonly string[], query: string): boolean => {
  const wanted = words(query)
  if (wanted.length === 0) return false
  const have = texts.flatMap(words)
  return wanted.every((word) => have.some((candidate) => candidate.startsWith(word)))
}
