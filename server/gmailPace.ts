export interface PaceOptions {
  readonly concurrent?: number
  readonly retries?: number
  readonly firstDelayMs?: number
  readonly maxDelayMs?: number
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
}

interface GoogleError {
  error?: {
    message?: string
    errors?: { reason?: string }[]
    details?: { reason?: string }[]
  }
}

const RATE_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'RATE_LIMIT_EXCEEDED'])

export const isRateLimited = async (response: Response): Promise<boolean> => {
  if (response.status === 429) return true
  if (response.status !== 403) return false
  const body = (await response.clone().json().catch(() => null)) as GoogleError | null
  const error = body?.error
  const reasons = [...(error?.errors ?? []), ...(error?.details ?? [])].map((item) => item.reason ?? '')
  return reasons.some((reason) => RATE_REASONS.has(reason)) || /quota exceeded.*per minute/i.test(error?.message ?? '')
}

const retryAfter = (response: Response): number | undefined => {
  const seconds = Number(response.headers.get('retry-after'))
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined
}

interface Lane {
  active: number
  readonly waiting: (() => void)[]
  pausedUntil: number
}

export const createPace = (options: PaceOptions = {}) => {
  const {
    concurrent = 4,
    retries = 5,
    firstDelayMs = 1000,
    maxDelayMs = 30_000,
    sleep = (ms: number) => Bun.sleep(ms),
    now = Date.now,
  } = options
  const lanes = new Map<string, Lane>()

  const laneOf = (key: string): Lane => {
    const found = lanes.get(key)
    if (found) return found
    const lane: Lane = { active: 0, waiting: [], pausedUntil: 0 }
    lanes.set(key, lane)
    return lane
  }

  const acquire = async (lane: Lane): Promise<void> => {
    for (;;) {
      const pause = lane.pausedUntil - now()
      if (pause > 0) await sleep(pause)
      else if (lane.active < concurrent) {
        lane.active++
        return
      } else await new Promise<void>((resolve) => lane.waiting.push(resolve))
    }
  }

  const release = (lane: Lane): void => {
    lane.active--
    lane.waiting.shift()?.()
  }

  return async (key: string, attempt: () => Promise<Response>): Promise<Response> => {
    const lane = laneOf(key)
    for (let tries = 0; ; tries++) {
      await acquire(lane)
      let response: Response
      try {
        response = await attempt()
      } finally {
        release(lane)
      }
      if (tries >= retries || !(await isRateLimited(response))) return response
      const delay = Math.min(maxDelayMs, retryAfter(response) ?? firstDelayMs * 2 ** tries)
      lane.pausedUntil = Math.max(lane.pausedUntil, now() + delay)
      await response.body?.cancel().catch(() => undefined)
    }
  }
}
