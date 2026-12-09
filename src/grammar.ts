const FORWARDED = '---------- Forwarded message ----------'

export interface GrammarParts {
  readonly before: string
  readonly text: string
  readonly after: string
}

export const grammarParts = (body: string): GrammarParts => {
  const cut = body.indexOf(FORWARDED)
  const own = cut === -1 ? body : body.slice(0, cut)
  const rest = cut === -1 ? '' : body.slice(cut)
  const text = own.trim()
  if (text === '') return { before: own, text: '', after: rest }
  const start = own.indexOf(text)
  return { before: own.slice(0, start), text, after: own.slice(start + text.length) + rest }
}

export const withFixed = (parts: GrammarParts, fixed: string): string => parts.before + fixed.trim() + parts.after

export type Grammar =
  | { readonly status: 'idle' }
  | { readonly status: 'checking'; readonly body: string }
  | { readonly status: 'fixed'; readonly original: string; readonly fixed: string }
  | { readonly status: 'note'; readonly text: string; readonly body: string }

export const IDLE: Grammar = { status: 'idle' }

export const grammarAfterEdit = (grammar: Grammar, body: string): Grammar => {
  if (grammar.status === 'fixed' && body !== grammar.fixed) return IDLE
  if (grammar.status === 'note' && body !== grammar.body) return IDLE
  return grammar
}

export const grammarResult = (asked: string, now: string, parts: GrammarParts, fixed: string): Grammar => {
  if (now !== asked) return { status: 'note', text: 'Not changed: the text was edited while it was checked.', body: now }
  const result = withFixed(parts, fixed)
  return result === asked ? { status: 'note', text: 'Nothing to fix.', body: now } : { status: 'fixed', original: asked, fixed: result }
}

export const GRAMMAR_EVENT = 'minimail-grammar'
