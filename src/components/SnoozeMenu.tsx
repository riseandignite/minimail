import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Thread } from '../../shared/types'
import { formatAhead } from '../format'
import { snoozeChoices } from '../snooze'

interface Props {
  readonly thread: Thread
  readonly onChoose: (until: number) => void
  readonly onClose: () => void
}

export const SnoozeMenu = ({ thread, onChoose, onClose }: Props) => {
  const waitingForReply = thread.messages.at(-1)?.mine === true
  const [choices] = useState(() => snoozeChoices(new Date(), waitingForReply))
  const first = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    first.current?.focus()
  }, [])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const picked = choices[Number(event.key) - 1]
    if (picked && !event.metaKey && !event.ctrlKey && !event.altKey) onChoose(picked.until)
    else if (event.key === 'Escape') onClose()
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div className="snooze" role="dialog" aria-label="Snooze" onKeyDown={onKeyDown} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) onClose()
    }}>
      <p className="faint">{waitingForReply ? 'Bring back if no reply by' : 'Snooze until'}</p>
      {choices.map((choice, index) => (
        <button key={choice.label} ref={index === 0 ? first : undefined} type="button" onClick={() => onChoose(choice.until)}>
          <span className="key faint">{index + 1}</span>
          <span>{choice.label}</span>
          <span className="faint">{formatAhead(choice.until)}</span>
        </button>
      ))}
    </div>
  )
}
