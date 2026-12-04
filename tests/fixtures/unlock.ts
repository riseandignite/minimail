export const KEY_HEADER = 'x-minimail-key'

export const printedTicket = (printed: string): string => /#key=([\w-]+)/.exec(printed)?.[1] ?? ''

export const redeem = (origin: string, ticket: string, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(origin + '/api/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ ticket }),
  })

export const unlock = async (origin: string, printed: string): Promise<string> => {
  const response = await redeem(origin, printedTicket(printed))
  const { key } = (await response.json()) as { key?: string }
  if (!key) throw new Error('The server did not give its key: ' + response.status)
  return key
}
