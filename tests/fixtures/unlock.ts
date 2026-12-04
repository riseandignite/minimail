// For tests that start a real server: get the API key the way a browser does,
// from the link the server prints as it starts (see server/lock.ts).

export const KEY_HEADER = 'x-minimail-key'

/** The ticket in the link a server printed, or '' when it printed none. */
export const printedTicket = (printed: string): string => /#key=([\w-]+)/.exec(printed)?.[1] ?? ''

/** Trade a ticket for the key. The answer is given whole, so a refusal can be tested too. */
export const redeem = (origin: string, ticket: string, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(origin + '/api/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ ticket }),
  })

/** The key of a server that has just started, given what it printed. */
export const unlock = async (origin: string, printed: string): Promise<string> => {
  const response = await redeem(origin, printedTicket(printed))
  const { key } = (await response.json()) as { key?: string }
  if (!key) throw new Error('The server did not give its key: ' + response.status)
  return key
}
