import type { Subscription, Unsubscribe, Unsubscribed } from '../shared/types'

export const subscriptionKey = (item: Pick<Subscription, 'account' | 'address'>): string => `${item.account}:${item.address}`

export type Outcome =
  | { readonly kind: 'working' }
  | { readonly kind: 'done'; readonly via: 'post' | 'mail' }
  | { readonly kind: 'page'; readonly url: string }
  | { readonly kind: 'opened' }
  | { readonly kind: 'failed'; readonly text: string }

export const outcomeOf = (done: Unsubscribed): Outcome =>
  done.via === 'web' ? { kind: 'page', url: done.to } : { kind: 'done', via: done.via }

export const pageOf = (item: Subscription, outcome: Outcome | undefined): string | null =>
  outcome?.kind === 'page' ? outcome.url : item.how.via === 'web' && outcome === undefined ? item.how.to : null

export const selectable = (item: Subscription, outcome: Outcome | undefined): boolean =>
  item.how.via !== 'web' &&
  (item.unsubscribedAt === undefined || item.stillSending === true) &&
  (outcome === undefined || outcome.kind === 'failed')

const WAY: Readonly<Record<Unsubscribe['via'], string>> = {
  post: 'One click',
  mail: 'By email',
  web: 'On their site',
}

export const WAY_TITLE: Readonly<Record<Unsubscribe['via'], (to: string) => string>> = {
  post: (to) => `Tells ${to} to stop sending you this.`,
  mail: (to) => `Sends an unsubscribe email to ${to} from this account.`,
  web: (to) => `Opens ${URL.parse(to)?.hostname ?? to} in your browser: Minimail cannot fill in their form.`,
}

export const statusText = (item: Subscription, outcome: Outcome | undefined, when: (time: number) => string): string => {
  switch (outcome?.kind) {
    case 'working':
      return 'Unsubscribing…'
    case 'done':
      return outcome.via === 'mail' ? 'Email sent' : 'Unsubscribed'
    case 'page':
      return 'Needs their page'
    case 'opened':
      return 'Page opened'
    case 'failed':
      return 'Failed'
  }
  if (item.stillSending) return 'Still sending'
  if (item.unsubscribedAt !== undefined) return `Unsubscribed ${when(item.unsubscribedAt)}`
  return WAY[item.how.via]
}

export const statusTitle = (item: Subscription, outcome: Outcome | undefined, when: (time: number) => string): string => {
  if (outcome?.kind === 'failed') return outcome.text
  if (outcome?.kind === 'page') return 'Their one-click address did not answer. Open their page to finish.'
  if (item.stillSending && item.unsubscribedAt !== undefined) {
    return `You unsubscribed ${when(item.unsubscribedAt)}, and they have written since. Try again, or mark them as spam.`
  }
  return WAY_TITLE[item.how.via](item.how.to)
}

const senders = (count: number): string => (count === 1 ? '1 sender' : `${count} senders`)

export const summaryText = (outcomes: readonly Outcome[]): string => {
  const count = (kind: Outcome['kind']): number => outcomes.filter((outcome) => outcome.kind === kind).length
  const done = count('done')
  const page = count('page')
  const failed = outcomes.flatMap((outcome) => (outcome.kind === 'failed' ? [outcome.text] : []))
  return [
    ...(done > 0 ? [`Unsubscribed from ${senders(done)}`] : []),
    ...(page > 0 ? [`${senders(page)} need${page === 1 ? 's' : ''} their page`] : []),
    ...(failed.length > 0 ? [`${failed.length} failed: ${failed[0]}`] : []),
  ].join('. ') || 'Nothing was unsubscribed.'
}

export interface ThreadRef {
  readonly account: string
  readonly id: string
}

export const leftInInbox = (
  items: readonly Subscription[],
  outcomes: ReadonlyMap<string, Outcome>,
  archived: ReadonlySet<string>,
): readonly ThreadRef[] =>
  items
    .filter((item) => outcomes.get(subscriptionKey(item))?.kind === 'done' && !archived.has(subscriptionKey(item)))
    .flatMap((item) => item.inbox.map((id) => ({ account: item.account, id })))
