import { useId, useState, type KeyboardEvent } from 'react'
import { suggest, useContacts, withChosen } from '../contacts'

interface Props {
  readonly id?: string
  readonly value: string
  readonly autoFocus?: boolean
  readonly onChange: (value: string) => void
}

export const AddressInput = ({ id, value, autoFocus, onChange }: Props) => {
  const contacts = useContacts()
  const list = useId()
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [active, setActive] = useState(0)
  const matches = focused && !dismissed ? suggest(contacts, value) : []
  const shown = Math.min(active, Math.max(matches.length - 1, 0))

  const change = (next: string): void => {
    setDismissed(false)
    setActive(0)
    onChange(next)
  }

  const choose = (index: number): void => {
    const contact = matches[index]
    if (contact) change(withChosen(value, contact))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (matches.length === 0 || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step !== 0) setActive((shown + step + matches.length) % matches.length)
    else if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) choose(shown)
    else if (event.key === 'Escape') setDismissed(true)
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <>
      <input
        id={id}
        autoFocus={autoFocus}
        type="text"
        inputMode="email"
        autoCapitalize="off"
        spellCheck={false}
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={matches.length > 0}
        aria-controls={list}
        aria-activedescendant={matches.length > 0 ? `${list}-${shown}` : undefined}
        value={value}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
        onChange={(event) => change(event.target.value)}
      />
      <ul id={list} role="listbox" className="suggestions" hidden={matches.length === 0}>
        {matches.map((contact, index) => (
          <li
            key={contact.email}
            id={`${list}-${index}`}
            role="option"
            aria-selected={index === shown}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setActive(index)}
            onClick={() => choose(index)}
          >
            {contact.name !== '' && <span className="who">{contact.name}</span>}
            <span className="faint">{contact.email}</span>
          </li>
        ))}
      </ul>
    </>
  )
}
