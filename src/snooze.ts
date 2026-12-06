export interface SnoozeChoice {
  readonly label: string
  readonly until: number
}

const MORNING = 8
const HOUR = 60 * 60_000

const morning = (from: Date, days: number): number => {
  const date = new Date(from)
  date.setDate(date.getDate() + days)
  date.setHours(MORNING, 0, 0, 0)
  return date.getTime()
}

const daysToNextWeek = (from: Date): number => {
  const toMonday = (8 - from.getDay()) % 7
  return toMonday < 2 ? toMonday + 7 : toMonday
}

export const snoozeChoices = (now: Date, waitingForReply: boolean): SnoozeChoice[] => [
  { label: 'In 3 hours', until: now.getTime() + 3 * HOUR },
  { label: 'Tomorrow morning', until: morning(now, 1) },
  { label: waitingForReply ? 'In 3 days' : 'Next week', until: waitingForReply ? morning(now, 3) : morning(now, daysToNextWeek(now)) },
  { label: waitingForReply ? 'In a week' : 'In a month', until: waitingForReply ? morning(now, 7) : morning(now, 30) },
]
