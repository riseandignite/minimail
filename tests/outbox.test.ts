import { expect, test } from 'bun:test'
import { endHold, holdMail, mailOnHold, sendHeldNow, Undone } from '../server/outbox'

const id = (): string => crypto.randomUUID()

const sender = () => {
  let sent = 0
  return { send: async () => ++sent, count: () => sent }
}

test('held mail goes out when its time is up', async () => {
  const mail = sender()
  const result = holdMail(id(), 20, mail.send)
  expect(mail.count()).toBe(0)
  expect(await result).toBe(1)
})

test('undo before the time is up keeps the mail from going', async () => {
  const mail = sender()
  const hold = id()
  const result = holdMail(hold, 5_000, mail.send)
  expect(endHold(hold, 'undo')).toBe(true)
  await expect(result).rejects.toBeInstanceOf(Undone)
  expect(mail.count()).toBe(0)
})

test('undo that arrives after the mail started going says it is too late', async () => {
  const hold = id()
  await holdMail(hold, 0, sender().send)
  expect(endHold(hold, 'undo')).toBe(false)
})

test('send now skips the rest of the wait', async () => {
  const mail = sender()
  const hold = id()
  const result = holdMail(hold, 5_000, mail.send)
  expect(endHold(hold, 'now')).toBe(false)
  expect(await result).toBe(1)
})

test('undo that overtakes its own send request still stops it', async () => {
  const mail = sender()
  const hold = id()
  expect(endHold(hold, 'undo')).toBe(true)
  await expect(holdMail(hold, 5_000, mail.send)).rejects.toBeInstanceOf(Undone)
  expect(mail.count()).toBe(0)
})

test('stopping sends everything still held, and waits for it', async () => {
  const first = sender()
  const second = sender()
  const results = [holdMail(id(), 30_000, first.send), holdMail(id(), 30_000, second.send)]
  expect(mailOnHold()).toBe(true)
  await sendHeldNow()
  expect([first.count(), second.count()]).toEqual([1, 1])
  expect(await Promise.all(results)).toEqual([1, 1])
  expect(mailOnHold()).toBe(false)
})
