import type { Unsubscribe } from '../shared/types'

export type AccountId = 'personal' | 'work' | 'studio'

export interface Account {
  readonly id: AccountId
  readonly email: string
  readonly label: string
}

const account = (id: AccountId, email: string): Account => ({ id, email, label: email.split('@')[0] ?? email })

export const ACCOUNTS: readonly Account[] = [
  account('personal', 'john.doe@example.com'),
  account('work', 'john@work.example'),
  account('studio', 'hello@studio.example'),
]

export const accountLabel = (id: AccountId): string =>
  ACCOUNTS.find((account) => account.id === id)?.label ?? id

export type Place = 'inbox' | 'screened' | 'sent' | 'archive' | 'spam'

export interface Message {
  readonly id: string
  readonly from: string
  readonly address?: string
  readonly unverified?: boolean
  readonly mine: boolean
  readonly at: number
  readonly body: string
  readonly original?: string
}

export interface Thread {
  readonly id: string
  readonly account: AccountId
  readonly subject: string
  readonly place: Place
  readonly unread: boolean
  readonly to?: string
  readonly cc?: string
  readonly reason?: string
  readonly summary?: string
  readonly unsubscribe?: Unsubscribe
  readonly messages: readonly Message[]
}

const HOUR = 60 * 60 * 1000
const now = Date.now()
const hoursAgo = (hours: number): number => now - hours * HOUR

interface Draft {
  from: string
  address?: string
  unverified?: boolean
  hours: number
  body: string
  mine?: boolean
  original?: string
}

const thread = (
  id: string,
  account: AccountId,
  place: Place,
  unread: boolean,
  subject: string,
  messages: readonly Draft[],
  extra: { reason?: string; summary?: string; to?: string; cc?: string; unsubscribe?: Unsubscribe } = {},
): Thread => ({
  id,
  account,
  place,
  unread,
  subject,
  ...extra,
  messages: messages.map((message, index) => ({
    id: `${id}-${index}`,
    from: message.from,
    ...(message.address ? { address: message.address } : {}),
    ...(message.unverified ? { unverified: true } : {}),
    mine: message.mine ?? false,
    at: hoursAgo(message.hours),
    body: message.body,
    ...(message.original ? { original: message.original } : {}),
  })),
})

const MASTHEAD =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="560" height="120"><rect width="560" height="120" fill="#1f3a2e"/>' +
      '<text x="32" y="72" font-family="Georgia,serif" font-size="34" fill="#f3efe4">Fieldnotes Weekly</text></svg>',
  )

const NEWSLETTER = `
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f3efe4"><tr><td align="center" style="padding:24px 12px">
  <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;font-family:Georgia,serif;color:#222222">
    <tr><td><img src="${MASTHEAD}" width="560" alt="Fieldnotes Weekly" style="display:block;width:100%"></td></tr>
    <tr><td style="padding:28px 32px 8px">
      <p style="margin:0;font:12px Helvetica,Arial,sans-serif;letter-spacing:1px;color:#777777">ISSUE 212</p>
      <h1 style="margin:6px 0 14px;font-size:28px;line-height:1.2">The quiet web</h1>
      <p style="margin:0 0 14px;font-size:16px;line-height:1.6">This week: small sites that refuse to grow, a font made from ferry timetables, and why nobody agrees on what a homepage is for.</p>
      <p style="margin:0 0 22px"><a href="https://fieldnotes.example/212" style="display:inline-block;padding:10px 18px;background:#1f3a2e;color:#ffffff;text-decoration:none;font:14px Helvetica,Arial,sans-serif">Read the issue</a></p>
    </td></tr>
    <tr><td style="padding:16px 32px 28px;border-top:1px solid #e6e1d3;font:12px Helvetica,Arial,sans-serif;color:#888888">
      You get this because you signed up at fieldnotes.example. <a href="https://fieldnotes.example/unsubscribe" style="color:#888888">Unsubscribe</a>
    </td></tr>
  </table>
</td></tr></table>`

export const THREADS: readonly Thread[] = [
  thread(
    't1',
    'work',
    'inbox',
    true,
    'Lease renewal, signed copy attached',
    [
      {
        from: 'You',
        mine: true,
        hours: 27,
        body: 'Hi Maya,\n\nSigned and attached. Can you confirm the new term starts on the 1st and that the rate stays flat for the full 24 months?\n\nThanks,\nJohn',
      },
      {
        from: 'Maya Chen',
        hours: 0.4,
        body: 'Hi John,\n\nThe countersigned copy is attached. The new term starts January 1 and the rate is fixed for all 24 months, as in clause 4.2.\n\nOne thing I need from you: the updated certificate of insurance before the 15th. The landlord will not release the deposit adjustment without it.\n\nMaya',
      },
    ],
    {
      summary:
        'The lease is countersigned. The new term starts January 1 with the rate fixed for 24 months. Maya needs your updated certificate of insurance before the 15th.',
    },
  ),
  thread('t2', 'studio', 'inbox', true, 'Your payout of $1,240.00 is on the way', [
    {
      from: 'Ledgerline',
      hours: 1.8,
      body: 'A payout of $1,240.00 was sent to your account ending in 4417.\n\nIt should arrive within two business days. Nothing is needed from you.',
    },
  ]),
  thread(
    't3',
    'work',
    'inbox',
    true,
    "Thursday's review moved to 3pm",
    [
      {
        from: 'Daniel Okafor',
        hours: 30,
        body: 'Team, the design review is Thursday at 11. Please add anything you want covered to the doc by Wednesday night.',
      },
      {
        from: 'Priya Raman',
        hours: 26,
        body: 'I have a conflict at 11. Could we do the afternoon instead? Anything after 2 works on my side.',
      },
      {
        from: 'You',
        mine: true,
        hours: 25,
        body: 'Afternoon works for me too. I would like twenty minutes for the onboarding flow.',
      },
      {
        from: 'Daniel Okafor',
        hours: 2.1,
        body: 'Moved to Thursday 3pm, same room.\n\nJohn, you have the first twenty minutes for onboarding. Priya follows with the pricing page. I will send the updated invite shortly.',
      },
    ],
    {
      summary:
        'The design review moved from Thursday 11am to Thursday 3pm, same room. You present onboarding for the first twenty minutes, then Priya covers the pricing page.',
    },
  ),
  thread('t4', 'personal', 'inbox', true, 'Dinner on Saturday?', [
    {
      from: 'Lena Fischer',
      hours: 5,
      body: 'Are you around Saturday? Thinking of the Georgian place on 9th, around 7:30. Hugo and Ana are in.\n\nLet me know by Thursday so I can book.',
    },
  ]),
  thread('t5', 'personal', 'inbox', false, 'Photos from the weekend', [
    {
      from: 'Mom',
      hours: 20,
      body: 'Finally got them off the camera. The one of you and Dad at the lake is my favourite.\n\nCall when you have a minute, no rush.',
    },
  ]),
  thread('t6', 'studio', 'inbox', false, 'Fix thread ordering when dates tie (#42)', [
    {
      from: 'Codeberth',
      hours: 22,
      body: 'tomalvarez opened a pull request.\n\nThreads with identical timestamps were sorting unpredictably between reloads. This sorts by message id as a tiebreaker and adds a test.',
    },
  ]),
  thread(
    't7',
    'work',
    'inbox',
    false,
    'Contract draft v3, two open questions',
    [
      {
        from: 'Priya Raman',
        hours: 46,
        body: 'Hi John,\n\nVersion 3 is in the shared folder. Legal accepted most of our changes. Two points are still open.\n\nFirst, the liability cap. They want it at twelve months of fees and we asked for twenty-four. I think eighteen is where this lands.\n\nSecond, the termination notice. They moved it from thirty days to sixty. I am fine with sixty if we get the same in return.\n\nIf you agree on both, I will send it back tomorrow morning.\n\nPriya',
      },
    ],
    {
      summary:
        'Contract v3 has two open points: the liability cap (Priya expects to settle at eighteen months of fees) and a sixty-day termination notice, which she accepts if it is mutual. She will send it back tomorrow if you agree.',
    },
  ),
  thread('t8', 'personal', 'inbox', false, 'Your trip to Lisbon is confirmed', [
    {
      from: 'Northline Air',
      hours: 52,
      body: 'Booking reference K7QM2P.\n\nDeparts Friday, December 18 at 6:40pm. Returns Sunday, December 27 at 11:15am.\n\nCheck-in opens 24 hours before departure.',
    },
  ]),
  thread('t9', 'studio', 'inbox', false, 'Landing page copy', [
    {
      from: 'Tom Alvarez',
      hours: 75,
      body: 'First pass at the headline and three sections is in the doc. I kept it short on purpose. Tell me if it is too dry.',
    },
    {
      from: 'You',
      mine: true,
      hours: 73,
      body: 'Not too dry. I would cut the second section entirely, it repeats the first.',
    },
    {
      from: 'Tom Alvarez',
      hours: 70,
      body: 'Agreed, cut. I also rewrote the pricing line so it says the number instead of hinting at it.',
    },
  ]),
  thread('t10', 'personal', 'inbox', false, 'Water shut-off Friday, 10am to noon', [
    {
      from: 'Alder Court Management',
      hours: 78,
      body: 'Water will be off in all units on Friday between 10am and noon while the riser valve on the third floor is replaced.',
    },
  ]),
  thread('t11', 'work', 'inbox', false, 'Intro: John and Jonas', [
    {
      from: 'Sofia Marques',
      hours: 98,
      body: 'John, meet Jonas. He ran payments at a marketplace about your size and has opinions about the migration you are planning.\n\nJonas, John is the person I mentioned. I will let you two take it from here.',
    },
  ], { cc: 'jonas.weber@example.com' }),
  thread('t12', 'personal', 'inbox', false, 'Your November statement is ready', [
    {
      from: 'Corner Bank',
      hours: 120,
      body: 'Your statement for November is available in online banking.',
    },
  ]),
  thread('t13', 'personal', 'inbox', false, 'That book I mentioned', [
    {
      from: 'Hugo Lindqvist',
      hours: 146,
      body: 'It is called The Soul of a New Machine. Old, but it reads like it was written last year. You can have my copy on Saturday.',
    },
  ]),
  thread('t14', 'personal', 'inbox', false, 'Your bill is ready: $84.12', [
    {
      from: 'Tidewater Electric',
      hours: 170,
      body: 'Your bill for the period ending November 28 is $84.12. It will be paid automatically on December 10.',
    },
  ]),

  thread(
    's1',
    'work',
    'screened',
    true,
    'Quick question about your outbound pipeline',
    [
      {
        from: 'Brightloop Growth',
        hours: 3,
        body: 'Hi John, I noticed your team is hiring and wondered who handles outbound. We book qualified meetings for companies like yours. Worth a quick call this week?',
      },
    ],
    { reason: 'Cold outreach' },
  ),
  thread(
    's2',
    'work',
    'screened',
    true,
    'Following up on my last email',
    [
      {
        from: 'Kelsey at Scalewise',
        hours: 7,
        body: 'Just floating this back to the top of your inbox. Do you have fifteen minutes on Thursday?',
      },
    ],
    { reason: 'Cold outreach' },
  ),
  thread(
    's3',
    'personal',
    'screened',
    true,
    'Issue 212: The quiet web',
    [
      {
        from: 'Fieldnotes Weekly',
        hours: 9,
        body: 'This week: small sites that refuse to grow, a font made from ferry timetables, and why nobody agrees on what a homepage is for.',
        original: NEWSLETTER,
      },
    ],
    { reason: 'Newsletter', unsubscribe: { via: 'post', to: 'fieldnotes.example' } },
  ),
  thread(
    's4',
    'personal',
    'screened',
    false,
    'Winter sale: up to 40% off',
    [
      {
        from: 'Nordhaus Furniture',
        hours: 28,
        body: 'Our winter sale starts today. Sofas, shelving and lighting are reduced until the end of the month.',
      },
    ],
    { reason: 'Promotion', unsubscribe: { via: 'mail', to: 'unsubscribe@nordhaus.example' } },
  ),
  thread(
    's5',
    'studio',
    'screened',
    false,
    'Senior engineers available this month',
    [
      {
        from: 'Ravi at TalentGrid',
        hours: 49,
        body: 'We have three senior engineers finishing contracts this month. Would it help if I sent their profiles?',
      },
    ],
    { reason: 'Cold outreach' },
  ),
  thread(
    's6',
    'personal',
    'screened',
    false,
    'You have 2,300 points expiring',
    [
      {
        from: 'Harbour Rewards',
        hours: 80,
        body: 'Your 2,300 points expire on December 31. Redeem them before then to keep their value.',
      },
    ],
    { reason: 'Promotion', unsubscribe: { via: 'web', to: 'https://rewards.harbour.example/preferences' } },
  ),
  thread(
    's7',
    'personal',
    'screened',
    true,
    'Action needed: confirm your Harbour Bank details',
    [
      {
        from: 'Harbour Bank Security',
        address: 'alerts@harbour-bank-verify.example',
        unverified: true,
        hours: 5,
        body: 'We noticed a sign-in from a new device. To keep your account open, confirm your details within 24 hours at \u0001harbourbank.example/confirm\u0002https://harbour-bank-verify.example/session?id=8841\u0003.',
      },
    ],
    { reason: 'Scam' },
  ),
  thread(
    'n1',
    'personal',
    'archive',
    false,
    'Issue 211: Slow software',
    [{ from: 'Fieldnotes Weekly', hours: 177, body: 'This week: apps that take their time on purpose, and a map of every public bench in Oslo.' }],
    { reason: 'Newsletter', unsubscribe: { via: 'post', to: 'fieldnotes.example' } },
  ),
  thread(
    'n2',
    'personal',
    'archive',
    false,
    'Issue 210: Paper maps',
    [{ from: 'Fieldnotes Weekly', hours: 345, body: 'This week: why paper maps are selling again, and the people who still fold them right.' }],
    { reason: 'Newsletter', unsubscribe: { via: 'post', to: 'fieldnotes.example' } },
  ),
  thread(
    'n3',
    'personal',
    'archive',
    false,
    'New in: lighting for short days',
    [{ from: 'Nordhaus Furniture', hours: 220, body: 'Lamps, shades and bulbs for the darker months, with free delivery this week.' }],
    { reason: 'Promotion', unsubscribe: { via: 'mail', to: 'unsubscribe@nordhaus.example' } },
  ),
  thread(
    'n4',
    'work',
    'archive',
    false,
    'The Paper Trail: what changed in tax rules this month',
    [{ from: 'The Paper Trail', hours: 30, body: 'Three changes for freelancers, a reminder about the January deadline, and a reader question on invoices.' }],
    { reason: 'Newsletter', unsubscribe: { via: 'post', to: 'papertrail.example' } },
  ),
  thread(
    'n5',
    'work',
    'archive',
    false,
    'The Paper Trail: year-end checklist',
    [{ from: 'The Paper Trail', hours: 200, body: 'Everything to file before December 31, in the order to do it.' }],
    { reason: 'Newsletter', unsubscribe: { via: 'post', to: 'papertrail.example' } },
  ),
  thread(
    'n6',
    'studio',
    'archive',
    false,
    'Last chance: 20% off frames',
    [{ from: 'Studio Supply Co', hours: 120, body: 'Our frame sale ends Sunday. Every size, every finish.' }],
    { reason: 'Promotion', unsubscribe: { via: 'mail', to: 'leave@studiosupply.example' } },
  ),

  thread('o1', 'work', 'sent', false, 'Onboarding flow, notes before Thursday', [
    {
      from: 'You',
      mine: true,
      hours: 24,
      body: 'Daniel,\n\nThree things I want to cover: the empty first screen, the permission prompt that fires too early, and the step we can delete outright.\n\nJohn',
    },
  ], { to: 'Daniel Okafor' }),
  thread('o2', 'personal', 'sent', false, 'Lisbon dates', [
    {
      from: 'You',
      mine: true,
      hours: 54,
      body: 'Booked. I land Friday the 18th in the evening and fly back on the 27th.',
    },
  ], { to: 'Lena Fischer' }),
  thread('o3', 'studio', 'sent', false, 'Invoice 0031', [
    {
      from: 'You',
      mine: true,
      hours: 100,
      body: 'Hi Tom,\n\nInvoice 0031 for November is attached. Same terms as before.\n\nJohn',
    },
  ], { to: 'Tom Alvarez' }),
]
