import { expect, test } from 'bun:test'
import { keyLabel, matchCommands, type Command } from '../src/commands'
import { shortcutOf } from '../src/keys'

const known = new Set(['Enter', '!', '/', '?', '1', '2', 'z'])
const press = (key: string, code: string, shiftKey = false) => shortcutOf({ key, code, shiftKey }, known)

test('letters are found by what they type on a Latin layout', () => {
  expect(press('e', 'KeyE')).toBe('e')
  expect(press('a', 'KeyQ')).toBe('a')
})

test('Caps Lock does not change the shortcut, Shift does', () => {
  expect(press('E', 'KeyE')).toBe('e')
  expect(press('E', 'KeyE', true)).toBe('E')
  expect(press('j', 'KeyJ', true)).toBe('J')
})

test('a Cyrillic layout reaches the letter printed on the same key', () => {
  expect(press('у', 'KeyE')).toBe('e')
  expect(press('о', 'KeyJ')).toBe('j')
  expect(press('.', 'Slash')).toBe('/')
  expect(press(',', 'Slash', true)).toBe('?')
})

test('signs keep their meaning wherever they sit', () => {
  expect(press('!', 'Digit1', true)).toBe('!')
  expect(press('?', 'Minus', true)).toBe('?')
  expect(press('&', 'Digit1')).toBe('1')
  expect(press('Enter', 'Enter')).toBe('Enter')
  expect(press('Tab', 'Tab')).toBeNull()
})

const command = (label: string, key: string | null = null, unlisted = false): Command => ({ key, label, run: () => {}, unlisted })

test('the command menu matches the start of words and lists first-word matches first', () => {
  const all = [command('Archive', 'e'), command('Go to Inbox', '1'), command('Move to inbox'), command('Next conversation', 'j', true)]
  expect(matchCommands(all, 'inb').map((each) => each.label)).toEqual(['Go to Inbox', 'Move to inbox'])
  expect(matchCommands(all, 'move in').map((each) => each.label)).toEqual(['Move to inbox'])
  expect(matchCommands(all, 'ive')).toEqual([])
  expect(matchCommands(all, '').map((each) => each.label)).toEqual(['Archive', 'Go to Inbox', 'Move to inbox'])
})

test('keys are written the way the keyboard shows them', () => {
  expect(keyLabel('e')).toBe('E')
  expect(keyLabel('!')).toBe('!')
  expect(keyLabel('Enter')).toBe('↵')
})
