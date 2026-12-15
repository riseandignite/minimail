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
  readonly 'aria-invalid'?: true
  readonly 'aria-describedby'?: string
}

export const Grow = ({ id, value, placeholder, label, disabled, readOnly, minRows = 1, onChange, onKeyDown, 'aria-invalid': invalid, 'aria-describedby': describedBy }: Props) => {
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
      aria-invalid={invalid}
      aria-describedby={describedBy}
      disabled={disabled}
      readOnly={readOnly}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
    />
  )
}
