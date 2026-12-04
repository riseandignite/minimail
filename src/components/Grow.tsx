import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'

interface Props {
  readonly id?: string
  readonly value: string
  readonly placeholder: string
  /** A name for the field when no visible label names it. */
  readonly label?: string
  readonly disabled?: boolean
  readonly minRows?: number
  readonly onChange: (value: string) => void
  readonly onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void
}

/** A textarea with no chrome that grows to fit what is typed in it. */
export const Grow = ({ id, value, placeholder, label, disabled, minRows = 1, onChange, onKeyDown }: Props) => {
  const element = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const textarea = element.current
    if (!textarea) return
    // Collapse first so the height can shrink when text is deleted.
    textarea.style.height = 'auto'
    textarea.style.height = `${textarea.scrollHeight}px`
  }, [value])

  return (
    <textarea
      ref={element}
      id={id}
      rows={minRows}
      value={value}
      placeholder={placeholder}
      aria-label={label}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
    />
  )
}
