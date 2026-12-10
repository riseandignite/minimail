export const LIMITED_BODY = 'Preview limited. Open this conversation in Gmail to read the full message.'
export class MailLimit extends Error {
  constructor() { super(LIMITED_BODY) }
}

export const MOST_MAIL_BYTES = 8 * 1024 * 1024

export const readMailJson = async <T>(response: Response, limit = MOST_MAIL_BYTES): Promise<T> =>
  JSON.parse(await readMailText(response, limit)) as T

export const readMailText = async (response: Response, limit: number): Promise<string> => {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Gmail returned an empty response.')
  let buffer = new Uint8Array(0)
  let bytes = 0
  try {
    if (Number(response.headers.get('Content-Length')) > limit) throw new MailLimit()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const next = bytes + value.byteLength
      if (next > limit) throw new MailLimit()
      if (next > buffer.length) {
        const grown = new Uint8Array(Math.min(limit, Math.max(next, 4096, buffer.length * 2)))
        grown.set(buffer)
        buffer = grown
      }
      buffer.set(value, bytes)
      bytes = next
    }
    return new TextDecoder().decode(buffer.subarray(0, bytes))
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }
}
