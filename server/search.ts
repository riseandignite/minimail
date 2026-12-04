// Search as you type. Gmail matches whole words only, so "secu" finds mail
// with the word "secu" and not mail about security. Mail Minimail has already
// fetched is searched here as well, where each word typed may be the start of
// a word in the mail.

const WORD = /[\p{L}\p{N}]+/gu

/** The words of a text, lowercased: runs of letters and digits. */
export const words = (text: string): string[] => text.toLowerCase().match(WORD) ?? []

/**
 * True when the query is plain words that can be matched here. Anything with
 * Gmail's search syntax (from:, quotes, a leading minus, OR) is left to Gmail.
 */
export const isPlainQuery = (query: string): boolean =>
  words(query).length > 0 && !/[:"()]|(^|\s)-|\bOR\b/.test(query)

/** True when every word of the query starts some word in the texts. */
export const matchesQuery = (texts: readonly string[], query: string): boolean => {
  const wanted = words(query)
  if (wanted.length === 0) return false
  const have = texts.flatMap(words)
  return wanted.every((word) => have.some((candidate) => candidate.startsWith(word)))
}
