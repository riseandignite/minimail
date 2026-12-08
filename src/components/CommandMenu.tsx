import { useId, useState, type KeyboardEvent } from 'react'
import { keyLabel, matchCommands, type Command } from '../commands'

interface Props {
  readonly commands: readonly Command[]
  readonly onRun: (command: Command) => void
  readonly onClose: () => void
}

export const CommandMenu = ({ commands, onRun, onClose }: Props) => {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const list = useId()
  const shown = matchCommands(commands, query)
  const current = Math.min(active, Math.max(shown.length - 1, 0))

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step !== 0 && shown.length > 0) setActive((current + step + shown.length) % shown.length)
    else if (event.key === 'Enter') {
      const chosen = shown[current]
      if (chosen) onRun(chosen)
    } else if (event.key === 'Escape') onClose()
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div
      className="palette"
      role="dialog"
      aria-label="Commands"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onClose()
      }}
    >
      <input
        autoFocus
        type="text"
        role="combobox"
        aria-label="Command"
        aria-expanded="true"
        aria-controls={list}
        aria-activedescendant={shown.length > 0 ? `${list}-${current}` : undefined}
        placeholder="Type a command"
        spellCheck={false}
        autoComplete="off"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(0)
        }}
        onKeyDown={onKeyDown}
      />
      <ul id={list} role="listbox" aria-label="Commands">
        {shown.map((command, index) => (
          <li
            key={command.label}
            id={`${list}-${index}`}
            role="option"
            aria-selected={index === current}
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => setActive(index)}
            onClick={() => onRun(command)}
          >
            <span>{command.label}</span>
            {command.key && <kbd>{keyLabel(command.key)}</kbd>}
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="faint">No command matches “{query.trim()}”.</p>}
    </div>
  )
}
