import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const VERBS = new Set(['send', 'batchModify', 'batchDelete', 'import', 'insert', 'watch', 'stop', 'profile'])

const UNITS: Readonly<Record<string, number>> = {
  'GET /threads': 10,
  'GET /threads/:id': 10,
  'POST /threads/:id/modify': 10,
  'GET /messages/:id': 5,
  'GET /messages/:id/attachments/:id': 5,
  'POST /messages/:id/modify': 5,
  'POST /messages/send': 100,
  'GET /labels/:id': 1,
  'GET /drafts': 5,
  'GET /drafts/:id': 5,
  'POST /drafts': 10,
  'PUT /drafts/:id': 15,
  'DELETE /drafts/:id': 10,
  'POST /drafts/send': 100,
  'GET /history': 2,
  'GET /profile': 1,
}

const UNKNOWN_UNITS = 10

export const routeOf = (method: string, path: string): string => {
  const segments = (path.split('?')[0] ?? '').split('/')
  const shape = segments.map((segment, index) => (index >= 2 && index % 2 === 0 && !VERBS.has(segment) ? ':id' : segment)).join('/')
  return `${method.toUpperCase()} ${shape}`
}

export const unitsOf = (route: string): number => UNITS[route] ?? UNKNOWN_UNITS

const counted = new Map<string, number>()

export const countCall = (method: string, path: string): void => {
  const route = routeOf(method, path)
  counted.set(route, (counted.get(route) ?? 0) + 1)
}

export interface CallCount {
  readonly route: string
  readonly calls: number
  readonly units: number
}

export const takeCallCounts = (): readonly CallCount[] => {
  const taken = [...counted].map(([route, calls]) => ({ route, calls, units: calls * unitsOf(route) })).toSorted((a, b) => b.units - a.units)
  counted.clear()
  return taken
}

export const callSummary = (counts: readonly CallCount[], minutes: number): string | null => {
  if (counts.length === 0) return null
  const calls = counts.reduce((sum, count) => sum + count.calls, 0)
  const units = counts.reduce((sum, count) => sum + count.units, 0)
  const parts = counts.map((count) => `${count.route} ${count.calls}`).join(', ')
  return `Gmail in the last ${minutes} minutes: ${calls} calls, about ${units} quota units (${parts})`
}

export const KEPT_LOG_LINES = 1000

export const keepCallLog = (file: string, summary: string, at: Date, most = KEPT_LOG_LINES): void => {
  const earlier = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((line) => line !== '') : []
  const lines = [...earlier, `${at.toISOString()} ${summary}`].slice(-most)
  writeFileSync(file, `${lines.join('\n')}\n`)
}
