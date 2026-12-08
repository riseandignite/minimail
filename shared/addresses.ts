const EMAIL = /^[^\s<>()",;:@]+@[^\s<>()",;:@]+$/u
const ANGLED = /^([^<>]*)<([^<>\s]+@[^<>\s]+)>$/

export const splitAddresses = (raw: string): string[] => {
  const parts: string[] = []
  let from = 0
  let quoted = false
  let depth = 0
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]
    if (char === '\\') index++
    else if (char === '"') quoted = !quoted
    else if (quoted) continue
    else if (char === '<' || char === '(') depth++
    else if ((char === '>' || char === ')') && depth > 0) depth--
    else if (char === ',' && depth === 0) {
      parts.push(raw.slice(from, index))
      from = index + 1
    }
  }
  parts.push(raw.slice(from))
  return parts.filter((part) => part.trim() !== '')
}

export const addressParts = (value: string): { readonly name: string; readonly email: string } | null => {
  const angled = ANGLED.exec(value)
  const email = angled ? angled[2] ?? '' : value
  return EMAIL.test(email) && !email.includes('=?') ? { name: angled ? angled[1] ?? '' : '', email } : null
}

export const notAnAddress = (raw: string): string | null =>
  splitAddresses(raw)
    .map((part) => part.trim())
    .find((part) => addressParts(part) === null) ?? null

export const addressProblem = (raw: string, field: string): string | null => {
  const wrong = notAnAddress(raw)
  return wrong === null ? null : `${field} holds something that is not an address: ${wrong}`
}
