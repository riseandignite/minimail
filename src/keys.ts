export interface KeyPress {
  readonly key: string
  readonly code: string
  readonly shiftKey: boolean
}

export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

const LATIN = /^[a-z]$/i
const LETTER_KEY = /^Key([A-Z])$/
const DIGIT_KEY = /^Digit([0-9])$/

const withShift = (letter: string, shift: boolean): string => (shift ? letter.toUpperCase() : letter.toLowerCase())

export const shortcutOf = ({ key, code, shiftKey }: KeyPress, known: ReadonlySet<string>): string | null => {
  if (LATIN.test(key)) return withShift(key, shiftKey)
  if (known.has(key)) return key
  const letter = LETTER_KEY.exec(code)?.[1]
  if (letter) return withShift(letter, shiftKey)
  const digit = DIGIT_KEY.exec(code)?.[1]
  if (digit) return digit
  if (code === 'Slash') return shiftKey ? '?' : '/'
  return null
}
