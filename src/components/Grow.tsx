import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'

interface Props {
  readonly id?: string
  readonly value: string
  readonly placeholder: string
  readonly label?: string
  readonly disabled?: boolean
  readonly readOnly?: boolean
  readonly minRows?: number
  readonly onChange: (value: string) => void
  readonly onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void
}

export const Grow = ({ id, value, placeholder, label, disabled, readOnly, minRows = 1, onChange, onKeyDown }: Props) => {
  const element = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const textarea = element.current
    if (!textarea) return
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
      readOnly={readOnly}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
    />
  )
}
