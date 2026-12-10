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

const sameYear = (time: number, now: number): boolean => new Date(time).getFullYear() === new Date(now).getFullYear()

const calendarDate = (time: number, now: number): string =>
  new Date(time).toLocaleDateString([], sameYear(time, now)
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' })

export const formatShort = (time: number, now: number = Date.now()): string => {
  const days = daysBetween(time, now)
  if (days === 0) return clock(time)
  if (days === 1) return 'Yesterday'
  if (days === -1) return 'Tomorrow'
  if (Math.abs(days) < 7) return new Date(time).toLocaleDateString([], { weekday: 'short' })
  return calendarDate(time, now)
}

export const formatFull = (time: number, now: number = Date.now()): string => {
  const days = daysBetween(time, now)
  if (days <= 0) return clock(time)
  return `${formatShort(time, now)}, ${clock(time)}`
}

export const formatAhead = (time: number, now: number = Date.now()): string => {
  const days = daysBetween(now, time)
  if (days <= 0) return `today, ${clock(time)}`
  if (days === 1) return `tomorrow, ${clock(time)}`
  if (days < 7) return `${new Date(time).toLocaleDateString([], { weekday: 'long' })}, ${clock(time)}`
  return `${calendarDate(time, now)}, ${clock(time)}`
}

export const formatSize = (bytes: number): string => {
  if (bytes < 1000) return `${bytes} bytes`
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`
  return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`
}

export const snippet = (body: string): string => plainText(body).replace(/\s+/g, ' ').trim().slice(0, 160)

const NAMED_MOST = 40

export const conversations = (count: number): string => (count === 1 ? '1 conversation' : `${count} conversations`)

export const named = (subject: string): string => {
  const plain = subject.replace(/\s+/g, ' ').trim()
  if (plain === '') return 'it'
  if (plain.length <= NAMED_MOST) return `“${plain}”`
  const cut = plain.slice(0, NAMED_MOST)
  const space = cut.lastIndexOf(' ')
  return `“${(space > NAMED_MOST / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, '')}…”`
}
