import { plainText } from '../shared/links'

const DAY = 24 * 60 * 60 * 1000

const startOfDay = (time: number): number => {
  const date = new Date(time)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

const daysBetween = (earlier: number, later: number): number =>
  Math.round((startOfDay(later) - startOfDay(earlier)) / DAY)

const clock = (time: number): string =>
  new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** Shortest label that still places a message in time: "9:42", "Yesterday", "Mon", "Nov 28". */
export const formatShort = (time: number, now: number = Date.now()): string => {
  const days = daysBetween(time, now)
  if (days <= 0) return clock(time)
  if (days === 1) return 'Yesterday'
  if (days < 7) return new Date(time).toLocaleDateString([], { weekday: 'short' })
  return new Date(time).toLocaleDateString([], { month: 'short', day: 'numeric' })
}

/** Label used inside a thread, where the exact time matters: "Yesterday, 9:42". */
export const formatFull = (time: number, now: number = Date.now()): string => {
  const days = daysBetween(time, now)
  if (days <= 0) return clock(time)
  return `${formatShort(time, now)}, ${clock(time)}`
}

/** A file size for people: "840 bytes", "12 KB", "3.4 MB". */
export const formatSize = (bytes: number): string => {
  if (bytes < 1000) return `${bytes} bytes`
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`
  return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`
}

/** The start of a body on one line, for previews. */
export const snippet = (body: string): string => plainText(body).replace(/\s+/g, ' ').trim().slice(0, 160)
