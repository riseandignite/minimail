// The pace every Gmail call goes through: a few calls per account at a time,
// and a wait for the whole account when Google says it was too fast.
//
//   bun test

import { expect, test } from 'bun:test'
import { createPace, isRateLimited } from '../server/gmailPace'

// Google's answer when one user's calls go past the per-minute limit, as it came.
const tooFast = (): Response =>
  Response.json(
    {
      error: {
        code: 403,
        message:
          "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com' for consumer 'project_number:1'.",
        errors: [{ message: 'Quota exceeded', domain: 'usageLimits', reason: 'rateLimitExceeded' }],
        status: 'PERMISSION_DENIED',
      },
    },
    { status: 403 },
  )

const forbidden = (): Response =>
  Response.json({ error: { code: 403, message: 'Insufficient Permission', errors: [{ reason: 'insufficientPermissions' }] } }, { status: 403 })

/** A clock that only moves when the pace sleeps, so the tests wait for nothing. */
const fakeTime = () => {
  let time = 0
  const slept: number[] = []
  return {
    slept,
    now: () => time,
    sleep: async (ms: number) => {
      slept.push(ms)
      time += ms
    },
  }
}

test('a per-minute quota answer counts as too fast, other refusals do not', async () => {
  expect(await isRateLimited(tooFast())).toBe(true)
  expect(await isRateLimited(new Response('', { status: 429 }))).toBe(true)
  expect(await isRateLimited(forbidden())).toBe(false)
  expect(await isRateLimited(Response.json({ error: { errors: [{ reason: 'dailyLimitExceeded' }] } }, { status: 403 }))).toBe(false)
  expect(await isRateLimited(new Response('not json', { status: 403 }))).toBe(false)
  expect(await isRateLimited(Response.json({}))).toBe(false)
})

test('the answer can still be read after it was checked', async () => {
  const answer = forbidden()
  await isRateLimited(answer)
  expect(((await answer.json()) as { error: { message: string } }).error.message).toBe('Insufficient Permission')
})

test('one account never has more than its share of calls open', async () => {
  const pace = createPace({ concurrent: 4 })
  let open = 0
  let most = 0
  const call = async () => {
    open++
    most = Math.max(most, open)
    await Bun.sleep(1)
    open--
    return Response.json({})
  }
  await Promise.all(Array.from({ length: 30 }, () => pace('a@x.example', call)))
  expect(most).toBe(4)
})

test('accounts do not wait for each other', async () => {
  const pace = createPace({ concurrent: 1 })
  let release = () => {}
  const held = pace('a@x.example', () => new Promise<Response>((resolve) => (release = () => resolve(Response.json({})))))
  const other = await pace('b@x.example', async () => Response.json({ ok: true }))
  expect(await other.json()).toEqual({ ok: true })
  release()
  await held
})

test('a call that was too fast is tried again after a wait, and the account waits with it', async () => {
  const clock = fakeTime()
  const pace = createPace({ concurrent: 4, firstDelayMs: 1000, ...clock })
  const answers = [tooFast(), tooFast(), Response.json({ id: 't1' })]
  const startedAt: number[] = []
  const first = await pace('a@x.example', async () => {
    startedAt.push(clock.now())
    return answers.shift() as Response
  })
  expect(await first.json()).toEqual({ id: 't1' })
  // Waits of 1 s, then 2 s.
  expect(startedAt).toEqual([0, 1000, 3000])
  expect(clock.slept).toEqual([1000, 2000])
})

test('a call that keeps being refused gives up and returns the refusal', async () => {
  const clock = fakeTime()
  const pace = createPace({ retries: 3, firstDelayMs: 1000, maxDelayMs: 3000, ...clock })
  let calls = 0
  const answer = await pace('a@x.example', async () => {
    calls++
    return tooFast()
  })
  expect(calls).toBe(4)
  expect(answer.status).toBe(403)
  expect(clock.slept).toEqual([1000, 2000, 3000])
})

test("Google's own Retry-After is followed", async () => {
  const clock = fakeTime()
  const pace = createPace(clock)
  const answers = [new Response('', { status: 429, headers: { 'Retry-After': '7' } }), Response.json({})]
  await pace('a@x.example', async () => answers.shift() as Response)
  expect(clock.slept).toEqual([7000])
})

test('other errors are returned at once, never tried again', async () => {
  const clock = fakeTime()
  const pace = createPace(clock)
  let calls = 0
  const answer = await pace('a@x.example', async () => {
    calls++
    return forbidden()
  })
  expect(answer.status).toBe(403)
  expect(calls).toBe(1)
  expect(clock.slept).toEqual([])
})

test('a call that throws gives its place back', async () => {
  const pace = createPace({ concurrent: 1 })
  await expect(pace('a@x.example', async () => { throw new Error('offline') })).rejects.toThrow('offline')
  const answer = await pace('a@x.example', async () => Response.json({ ok: true }))
  expect(await answer.json()).toEqual({ ok: true })
})
