import { MailLimit, MOST_MAIL_BYTES } from '../../server/mailLimits'

type Gmail = (account: string, path: string) => Promise<unknown>

export const batches: number[] = []

export const batchThrough = (gmail: Gmail) => async (account: string, paths: readonly string[]) => {
  batches.push(paths.length)
  return Promise.all(
    paths.map(async (path) => {
      try {
        return { status: 200, body: JSON.stringify(await gmail(account, path)) }
      } catch (error) {
        if (error instanceof MailLimit) return { status: 200, body: ' '.repeat(MOST_MAIL_BYTES + 1) }
        if (error instanceof Error && 'status' in error && typeof error.status === 'number') return { status: error.status, body: '' }
        throw error
      }
    }),
  )
}
