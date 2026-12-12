import { describe, expect, it } from 'vitest'
import { groupBySubject, isCategoryName, statesPrice, MAX_PRODUCTS, MAX_QUERIES, MAX_TECHNOLOGIES, mentionsSubject, planReplace, selectPassages, tidyQueries, type ScreenedPage } from '@/domain/research'

const NOW = new Date('2026-12-12T00:00:00Z')
const page = (url: string, subjectName: string, over: Partial<ScreenedPage> = {}): ScreenedPage => ({
  url,
  title: 'Page',
  snippet: '',
  publishedAt: null,
  score: 0.5,
  relevance: 3,
  subjectName,
  subjectKind: 'product',
  ...over,
})

describe('tidyQueries', () => {
  it('drops repeats and unknown cards and keeps at most 8', () => {
    const queries = [
      { text: 'reminder   software', purpose: 'product' as const, forCardId: 'c1', why: '' },
      { text: 'Reminder Software', purpose: 'product' as const, why: '' },
      { text: 'sms api', purpose: 'technology' as const, forCardId: 'nope', why: '' },
      ...Array.from({ length: 12 }, (_, i) => ({ text: `query ${i}`, purpose: 'complaint' as const, why: '' })),
    ]
    const tidy = tidyQueries({ queries }, new Set(['c1']))
    expect(tidy).toHaveLength(MAX_QUERIES)
    expect(tidy.slice(0, 2)).toMatchObject([{ text: 'reminder software', forCardId: 'c1' }, { text: 'sms api', forCardId: undefined }])
  })
})

describe('groupBySubject', () => {
  it("takes one of the vendor's own pages first, then independent ones from different sites", () => {
    const [subject] = groupBySubject(
      [
        page('https://blog.example/a', 'Remindly'),
        page('https://blog.example/b', 'Remindly'),
        page('https://www.g2.com/products/remindly', 'remindly'),
        page('https://remindly.com/pricing', 'Remindly', { relevance: 2 }),
      ],
      NOW,
    )
    expect(subject).toMatchObject({ name: 'Remindly', kind: 'product', relevance: 3 })
    expect(subject.pages.map((p) => [p.url, p.pageKind])).toEqual([
      ['https://remindly.com/pricing', 'official'],
      ['https://www.g2.com/products/remindly', 'review'],
      ['https://blog.example/a', 'other'],
    ])
  })

  it('keeps at most 8 products and 5 technologies, and skips pages about no subject', () => {
    const products = Array.from({ length: 11 }, (_, i) => page(`https://p${i}.example/`, `Product ${i}`))
    const technologies = Array.from({ length: 7 }, (_, i) => page(`https://t${i}.example/`, `Library ${i}`, { subjectKind: 'technology' }))
    const subjects = groupBySubject([...products, ...technologies, page('https://x.example/', '')], NOW)
    expect(subjects.filter((s) => s.kind === 'product')).toHaveLength(MAX_PRODUCTS)
    expect(subjects.filter((s) => s.kind === 'technology')).toHaveLength(MAX_TECHNOLOGIES)
  })

  it('takes in weakly relevant subjects only when there would be fewer than three', () => {
    const weak = (name: string) => page(`https://${name}.example/`, name, { relevance: 1 })
    expect(groupBySubject([page('https://a.example/', 'a'), weak('b'), weak('c'), weak('d'), page('https://z.example/', 'z', { relevance: 0 })], NOW).map((s) => s.name)).toEqual(['a', 'b', 'c'])
  })
})

describe('selectPassages', () => {
  it('sends a short page whole', () => {
    expect(selectPassages('Short page.')).toEqual([{ label: 'Text', text: 'Short page.' }])
  })

  it('picks the opening and the passages about prices and limits from a long page', () => {
    const filler = 'Lorem ipsum dolor sit amet. '.repeat(200)
    const text = `Intro to Remindly. ${filler}Pricing: the Starter plan costs $29 per month. ${filler}It doesn't send two-way messages, users wish it did. ${filler}`
    const passages = selectPassages(text, { maxChars: 3000, chunk: 1000 })
    const joined = passages.map((p) => p.text).join('\n')
    expect(passages[0].label).toBe('Opening')
    expect(joined).toContain('$29 per month')
    expect(joined).toContain("doesn't send two-way messages")
    expect(joined.length).toBeLessThanOrEqual(3002)
  })
})

describe('mentionsSubject', () => {
  it('finds a name as words, however it is spaced, but not inside another word', () => {
    expect(mentionsSubject('Try Cal.com today', 'Cal.com')).toBe(true)
    expect(mentionsSubject('Simple Practice is billed monthly', 'SimplePractice')).toBe(true)
    expect(mentionsSubject('Open your calendar', 'Cal')).toBe(false)
    expect(mentionsSubject('A page about something else', 'Remindly (app)')).toBe(false)
  })
})

describe('planReplace', () => {
  const existing = [
    { id: 'sys', subjectName: 'Remindly', addedBy: 'system' as const, url: 'https://remindly.example/' },
    { id: 'mine', subjectName: 'ClinicPing', addedBy: 'user' as const, url: 'https://clinicping.example/' },
  ]
  const row = (subjectName: string, addedBy: 'system' | 'user', url = `https://${subjectName}.example/x`) => ({ subjectName, addedBy, url })

  it("replaces the system rows on a re-run and leaves the user's row, also when the run finds it again", () => {
    expect(planReplace(existing, [row('clinicping', 'system'), row('Other', 'system')], true)).toEqual({ drop: ['sys'], add: [row('Other', 'system')] })
  })

  it('lets a link the user adds replace the row of the same subject or page', () => {
    expect(planReplace(existing, [row('remindly', 'user')], false).drop).toEqual(['sys'])
    expect(planReplace(existing, [row('Renamed', 'user', 'https://clinicping.example/')], false).drop).toEqual(['mine'])
    expect(planReplace(existing, [row('New', 'user')], false).drop).toEqual([])
  })

  it('removes nothing when a run keeps the earlier rows and has none to add', () => {
    expect(planReplace(existing, [], false)).toEqual({ drop: [], add: [] })
  })
})

describe('selectPassages with a subject', () => {
  it('reads the section about the subject, also when other sections have more price words', () => {
    const filler = (name: string, extra = '') => `${name}. ${extra}${'Some words about this tool. '.repeat(40)}`.slice(0, 1000).padEnd(1000, '.')
    const sections = ['Intro', 'Other A', 'Other B', 'Other C', 'Acme Care', 'Other D'].map((n) => filler(n, n.startsWith('Other') ? 'Pricing: $10 per month, free plan, limits apply. ' : ''))
    const text = sections.join('')
    const read = (subject?: string) => selectPassages(text, { maxChars: 3000, chunk: 1000, subject }).map((p) => p.text).join()
    expect(read()).not.toContain('Acme Care')
    expect(read('Acme Care')).toContain('Acme Care')
  })
})

describe('isCategoryName', () => {
  const context = ['An app that helps small clinics reduce missed appointments.', 'clinic appointment reminder software', 'SMS and email notification API']

  it('takes a kind of product for no name', () => {
    for (const name of ['Appointment Reminder Software', 'Clinic reminder apps', 'Notification API', 'Online booking system']) {
      expect(isCategoryName(name, [...context, 'online booking']), name).toBe(true)
    }
  })

  it('keeps product names, also ones made of everyday words', () => {
    for (const name of ['Appointment Reminder', 'Remindly', 'ClinicPing', 'GOV.UK Notify', 'Practice Web', 'Acme Reminder Software', 'Jane App']) {
      expect(isCategoryName(name, context), name).toBe(false)
    }
  })
})

describe('statesPrice', () => {
  it('needs an amount or "free"', () => {
    for (const quote of ['Starter costs $29 per month', '10 EUR a month', 'from 199.000đ', 'it is 45 per user', 'Free plan with 10,000 events', 'free for one doctor']) {
      expect(statesPrice(quote, 'product'), quote).toBe(true)
    }
    for (const quote of ['Scalable pricing for practices of all sizes', 'just a small rate for each message sent', 'Start your free trial today', 'Call our toll-free number', 'free up your staff', 'Start Free TrialBook', "it's free to try", '500 appointments per month']) {
      expect(statesPrice(quote, 'product'), quote).toBe(false)
    }
  })

  it('takes a licence for a technology only', () => {
    expect(statesPrice('Released under the MIT licence', 'technology')).toBe(true)
    expect(statesPrice('An open-source gateway', 'technology')).toBe(true)
    expect(statesPrice('An open-source gateway', 'product')).toBe(false)
  })
})
