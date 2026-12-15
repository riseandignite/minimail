import { useId, useState, type KeyboardEvent } from 'react'
import { suggest, useContacts, withChosen } from '../contacts'

interface Props {
  readonly id?: string
  readonly value: string
  readonly autoFocus?: boolean
  readonly onChange: (value: string) => void
  readonly onEnter?: () => void
  readonly 'aria-invalid'?: true
  readonly 'aria-describedby'?: string
}

export const AddressInput = ({ id, value, autoFocus, onChange, onEnter, 'aria-invalid': invalid, 'aria-describedby': describedBy }: Props) => {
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

  const steer = (key: string, shift: boolean): boolean => {
    const step = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0
    if (step !== 0) setActive((shown + step + matches.length) % matches.length)
    else if (key === 'Enter' || (key === 'Tab' && !shift)) choose(shown)
    else if (key === 'Escape') setDismissed(true)
    else return false
    return true
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey
    if (plain && matches.length > 0) {
      if (!steer(event.key, event.shiftKey)) return
      event.preventDefault()
      event.stopPropagation()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (plain) onEnter?.()
    }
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
        aria-invalid={invalid}
        aria-describedby={describedBy}
        value={value}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
        onChange={(event) => change(event.target.value)}
      />
      <ul id={list} role="listbox" aria-label="Suggested addresses" className="suggestions" hidden={matches.length === 0}>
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
