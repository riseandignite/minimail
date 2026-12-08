export const MOST_HELD_MS = 30_000
const REMEMBERED_MS = 10 * 60_000

export type HoldEnding = 'undo' | 'now'

export class Undone extends Error {
  constructor() {
    super('Not sent: you undid it.')
  }
}

interface Waiting {
  readonly send: () => void
  readonly undo: () => void
}

const waiting = new Map<string, Waiting>()
const sending = new Set<Promise<unknown>>()
const begun = new Set<string>()
const early = new Map<string, HoldEnding>()

const remember = (set: { delete: (key: string) => boolean }, id: string): void => {
  setTimeout(() => set.delete(id), REMEMBERED_MS).unref()
}

export const holdMail = <T>(id: string, ms: number, send: () => Promise<T>): Promise<T> => {
  const told = early.get(id)
  early.delete(id)
  if (told === 'undo') return Promise.reject(new Undone())
  return new Promise<T>((resolve, reject) => {
    const start = (): void => {
      clearTimeout(timer)
      waiting.delete(id)
      begun.add(id)
      remember(begun, id)
      const run = send()
      sending.add(run)
      void run.then(
        () => sending.delete(run),
        () => sending.delete(run),
      )
      resolve(run)
    }
    const timer = setTimeout(start, told === 'now' ? 0 : Math.min(Math.max(ms, 0), MOST_HELD_MS))
    waiting.set(id, {
      send: start,
      undo: () => {
        clearTimeout(timer)
        waiting.delete(id)
        reject(new Undone())
      },
    })
  })
}

export const endHold = (id: string, ending: HoldEnding): boolean => {
  const held = waiting.get(id)
  if (held) {
    if (ending === 'undo') held.undo()
    else held.send()
    return ending === 'undo'
  }
  if (begun.has(id)) return false
  early.set(id, ending)
  remember(early, id)
  return ending === 'undo'
}

export const mailOnHold = (): boolean => waiting.size > 0 || sending.size > 0

export const sendHeldNow = async (): Promise<void> => {
  for (const held of [...waiting.values()]) held.send()
  await Promise.allSettled([...sending])
}
