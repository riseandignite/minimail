import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { Thread } from '../../shared/types'
import { formatAhead } from '../format'
import { snoozeChoices } from '../snooze'

interface Props {
  readonly threads: readonly Thread[]
  readonly onChoose: (until: number) => void
  readonly onClose: () => void
}

const EDGE = 8
const GAP = 6

const ANCHORS = ['[data-key="B"]', '.row[aria-current="true"] .line']

const onScreen = (box: DOMRect): boolean => box.bottom > 0 && box.top < window.innerHeight

const within = (value: number, least: number, most: number): number => Math.max(least, Math.min(value, most))

export const placeMenu = (anchor: DOMRect | null, menu: { width: number; height: number }, view: { width: number; height: number }): CSSProperties => {
  const lowest = view.height - menu.height - EDGE
  if (anchor === null) return { top: within(EDGE * 8, EDGE, lowest), left: within((view.width - menu.width) / 2, EDGE, view.width - menu.width - EDGE), marginLeft: 0 }
  const below = anchor.bottom + GAP
  const above = anchor.top - GAP - menu.height
  const top = below <= lowest ? below : above >= EDGE ? above : within(below, EDGE, lowest)
  return { top, left: within(anchor.left, EDGE, view.width - menu.width - EDGE), marginLeft: 0 }
}

const besideWhatItSnoozes = (menu: HTMLElement): CSSProperties => {
  const anchor = ANCHORS.map((selector) => document.querySelector(selector)?.getBoundingClientRect()).find(
    (box): box is DOMRect => box !== undefined && onScreen(box),
  )
  return placeMenu(anchor ?? null, { width: menu.offsetWidth, height: menu.offsetHeight }, { width: window.innerWidth, height: window.innerHeight })
}

const snoozeTitle = (count: number, waitingForReply: boolean): string => {
  const what = waitingForReply ? 'Bring back if no reply by' : 'Snooze until'
  return count > 1 ? `${what} (${count} conversations)` : what
}

export const SnoozeMenu = ({ threads, onChoose, onClose }: Props) => {
  const waitingForReply = threads.every((thread) => thread.messages.at(-1)?.mine === true)
  const [choices] = useState(() => snoozeChoices(new Date(), waitingForReply))
  const first = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<CSSProperties | null>(null)
  const title = useId()

  useLayoutEffect(() => {
    if (menu.current) setPlace(besideWhatItSnoozes(menu.current))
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
    <div ref={menu} className="snooze" style={place ?? undefined} role="dialog" aria-labelledby={title} onKeyDown={onKeyDown} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) onClose()
    }}>
      <p className="faint" id={title}>{snoozeTitle(threads.length, waitingForReply)}</p>
      {choices.map((choice, index) => (
        <button
          key={choice.label}
          ref={index === 0 ? first : undefined}
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChoose(choice.until)}
        >
          <span className="key faint">{index + 1}</span>
          <span>{choice.label}</span>
          <span className="faint">{formatAhead(choice.until)}</span>
        </button>
      ))}
    </div>
  )
}
