import { useEffect, useRef, useState } from 'react'
import { api, errorText } from '../api'
import { GRAMMAR_EVENT, grammarAfterEdit, grammarParts, grammarResult, IDLE, type Grammar } from '../grammar'

export interface GrammarControl {
  readonly grammar: Grammar
  readonly checking: boolean
  readonly fix: () => Promise<void>
  readonly undo: () => void
}

export const useGrammar = (body: string, setBody: (body: string) => void, enabled = true): GrammarControl => {
  const [grammar, setGrammar] = useState<Grammar>(IDLE)
  const latest = useRef(body)
  latest.current = body
  const write = useRef(setBody)
  write.current = setBody
  const alive = useRef(true)

  useEffect(() => setGrammar((was) => grammarAfterEdit(was, body)), [body])

  const fix = async () => {
    if (!enabled || grammar.status === 'checking') return
    const asked = latest.current
    const parts = grammarParts(asked)
    if (parts.text === '') {
      setGrammar({ status: 'note', text: 'Write something first.', body: asked })
      return
    }
    setGrammar({ status: 'checking', body: asked })
    try {
      const { text } = await api.grammar(parts.text)
      if (!alive.current) return
      const next = grammarResult(asked, latest.current, parts, text)
      if (next.status === 'fixed') write.current(next.fixed)
      setGrammar(next)
    } catch (error) {
      if (alive.current) setGrammar({ status: 'note', text: `Not checked: ${errorText(error)}`, body: latest.current })
    }
  }

  const undo = () => {
    if (grammar.status !== 'fixed' || latest.current !== grammar.fixed) return
    write.current(grammar.original)
    setGrammar(IDLE)
  }

  const run = useRef(fix)
  run.current = fix
  useEffect(() => {
    alive.current = true
    const onAsk = () => void run.current()
    window.addEventListener(GRAMMAR_EVENT, onAsk)
    return () => {
      alive.current = false
      window.removeEventListener(GRAMMAR_EVENT, onAsk)
    }
  }, [])

  return { grammar, checking: grammar.status === 'checking', fix, undo }
}

export const GRAMMAR_TITLE = 'Fix spelling and grammar, keeping your words (⌘;)'

export const grammarLabel = (grammar: Grammar): string =>
  grammar.status === 'checking' ? 'Checking…' : grammar.status === 'fixed' ? 'Undo fix' : 'Fix grammar'

export const isGrammarKey = (event: { readonly metaKey: boolean; readonly ctrlKey: boolean; readonly key: string }): boolean =>
  (event.metaKey || event.ctrlKey) && event.key === ';'
