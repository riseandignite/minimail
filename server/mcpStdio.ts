import { lstatSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

const at = process.argv.indexOf('--socket')
const socket = at === -1 ? '' : (process.argv[at + 1] ?? '')

const NOT_RUNNING = 'Minimail is not running. Open it, then try again.'

const problem = (): string | null => {
  const me = process.getuid?.()
  try {
    const file = lstatSync(socket)
    const folder = statSync(dirname(socket))
    if (!file.isSocket() || file.uid !== me) return 'Refused: the Minimail socket does not belong to you.'
    if (!folder.isDirectory() || folder.uid !== me || (folder.mode & 0o077) !== 0) {
      return `Refused: ${dirname(socket)} must belong to you and be closed to other users.`
    }
    return null
  } catch {
    return NOT_RUNNING
  }
}

const write = (message: unknown): void => {
  process.stdout.write(JSON.stringify(message) + '\n')
}

const ids = (line: string): (string | number | null)[] => {
  try {
    const parsed: unknown = JSON.parse(line)
    return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((each: unknown) => {
      const id = typeof each === 'object' && each !== null ? (each as { id?: unknown }).id : undefined
      return typeof id === 'string' || typeof id === 'number' || id === null ? [id] : []
    })
  } catch {
    return [null]
  }
}

const fail = (line: string, message: string): void => {
  for (const id of ids(line)) write({ jsonrpc: '2.0', id, error: { code: -32000, message } })
}

const forward = async (line: string): Promise<void> => {
  const refused = problem()
  if (refused !== null) return fail(line, refused)
  let response: Response
  try {
    response = await fetch('http://minimail/mcp', {
      unix: socket,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: line,
    })
  } catch {
    return fail(line, NOT_RUNNING)
  }
  if (response.status === 202) return
  const text = await response.text()
  try {
    write(JSON.parse(text))
  } catch {
    fail(line, `Minimail answered ${response.status}.`)
  }
}

if (socket === '') {
  console.error('Usage: bun mcpStdio.ts --socket <path>. Copy the command from Minimail: Settings, Agents.')
  process.exit(2)
}

for await (const line of console) {
  if (line.trim() !== '') await forward(line)
}
