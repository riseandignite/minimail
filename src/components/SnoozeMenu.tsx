import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { Thread } from '../../shared/types'
import { formatAhead } from '../format'
import { snoozeChoices } from '../snooze'

interface Props {
  readonly thread: Thread
  readonly onChoose: (until: number) => void
  readonly onClose: () => void
}

const EDGE = 8
const GAP = 6

const besideSnoozeButton = (menu: HTMLElement): CSSProperties | null => {
  const button = document.querySelector('[data-tool="snooze"]')
  if (!button) return null
  const anchor = button.getBoundingClientRect()
  const widest = window.innerWidth - menu.offsetWidth - EDGE
  return { top: anchor.bottom + GAP, left: Math.max(EDGE, Math.min(anchor.left, widest)), marginLeft: 0 }
}

export const SnoozeMenu = ({ thread, onChoose, onClose }: Props) => {
  const waitingForReply = thread.messages.at(-1)?.mine === true
  const [choices] = useState(() => snoozeChoices(new Date(), waitingForReply))
  const first = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<CSSProperties | null>(null)

  useLayoutEffect(() => {
    if (menu.current) setPlace(besideSnoozeButton(menu.current))
  }, [])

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
    <div ref={menu} className="snooze" style={place ?? undefined} role="dialog" aria-label="Snooze" onKeyDown={onKeyDown} onBlur={(event) => {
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
