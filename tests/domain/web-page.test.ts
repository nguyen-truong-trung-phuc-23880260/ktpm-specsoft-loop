import { describe, expect, it } from 'vitest'
import { cellWarnings, classifyPage, dedupePages, isAllowedUrl, normalizeUrl, supportsDifferentiator, trustOf, WARNINGS, type PageHit } from '@/domain/web-page'

const NOW = new Date('2026-12-12T00:00:00Z')
const hit = (over: Partial<PageHit> & { url: string }): PageHit => ({ title: 'T', snippet: '', publishedAt: null, score: 0.5, ...over })

describe('URL cleaning', () => {
  it('drops fragments, tracking parameters and trailing slashes, and keeps what selects the page', () => {
    expect(normalizeUrl('https://Acme.example/pricing/?utm_source=x&gclid=1&plan=team#top')).toBe('https://acme.example/pricing?plan=team')
    expect(normalizeUrl('https://acme.example/')).toBe('https://acme.example/')
  })

  it('merges results for one page, keeping the longer snippet and the date', () => {
    const merged = dedupePages([
      hit({ url: 'https://www.acme.example/pricing', snippet: 'short', score: 0.9 }),
      hit({ url: 'https://acme.example/pricing/?utm_medium=a', snippet: 'a longer snippet', publishedAt: '2026-01-01T00:00:00.000Z' }),
    ])
    expect(merged).toEqual([hit({ url: 'https://www.acme.example/pricing', snippet: 'a longer snippet', publishedAt: '2026-01-01T00:00:00.000Z', score: 0.9 })])
  })
})

describe('allowed links', () => {
  it('allows public http and https addresses', () => {
    expect(isAllowedUrl('https://acme.example/pricing')).toBe(true)
    expect(isAllowedUrl('http://docs.acme.example')).toBe(true)
  })

  it.each([
    'ftp://acme.example/x',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:secret@acme.example',
    'http://localhost:3000/api/projects',
    'http://localhost./x',
    'http://app.localhost/x',
    'http://db.internal/x',
    'http://printer.local',
    'http://intranet/x',
    'http://127.0.0.1/x',
    'http://2130706433/x',
    'http://0x7f.0.0.1/x',
    'http://192.168.1.1/',
    'http://8.8.8.8/',
    'http://[::1]/x',
    'not a url',
  ])('refuses %s', (url) => {
    expect(isAllowedUrl(url)).toBe(false)
  })
})

describe('page kinds', () => {
  const kind = (url: string, title = 'Title', name = 'Acme Reminders', others: string[] = []) => classifyPage({ url, title }, { name }, others)

  it("knows the subject's own domain and its documentation", () => {
    expect(kind('https://www.acmereminders.com/pricing')).toBe('official')
    expect(kind('https://docs.acmereminders.com/limits')).toBe('docs')
    expect(kind('https://acmereminders.com/help/sms')).toBe('docs')
    expect(kind('https://www.twilio.com/sms', 'SMS', 'Twilio SMS')).toBe('official')
    expect(kind('https://calendar.google.com/about', 'About', 'Google Calendar')).toBe('official')
    expect(kind('https://cal.com/pricing', 'Pricing', 'Cal.com')).toBe('official')
    expect(kind('https://getremindly.com/', 'Home', 'Remindly')).toBe('official')
  })

  it('does not take a site for the vendor because it shares a common word', () => {
    expect(kind('https://appointment.example/x', 'Title', 'Appointment Reminder Pro')).toBe('other')
  })

  it('knows repositories, review sites, forums and news', () => {
    expect(kind('https://github.com/acme/reminders')).toBe('repository')
    expect(kind('https://www.g2.com/products/acme/reviews', 'Acme Reviews')).toBe('review')
    expect(kind('https://www.reddit.com/r/clinic/comments/1', 'Acme vs Remindly?')).toBe('forum')
    expect(kind('https://community.acmereminders.com/t/1')).toBe('forum')
    expect(kind('https://techcrunch.com/2026/acme')).toBe('news')
  })

  it('knows comparisons written to sell, by title or by a rival domain', () => {
    expect(kind('https://blog.example/a', '10 Acme alternatives')).toBe('vendor_comparison')
    expect(kind('https://blog.example/a', 'Acme vs Remindly')).toBe('vendor_comparison')
    expect(kind('https://blog.example/a', 'The 7 best patient reminder tools')).toBe('vendor_comparison')
    expect(kind('https://blog.example/best-reminder-apps', 'Reminders')).toBe('vendor_comparison')
    expect(kind('https://acmereminders.com/a', 'Acme vs Remindly')).toBe('vendor_comparison')
    expect(kind('https://remindly.com/blog/acme', 'Acme pricing', 'Acme Reminders', ['Remindly'])).toBe('vendor_comparison')
  })
})

describe('trust and warnings', () => {
  it('scores by kind and age, and warns', () => {
    expect(trustOf({ pageKind: 'official', publishedAt: '2026-06-01T00:00:00Z' }, NOW)).toEqual({ score: 0.9, warnings: [] })
    expect(trustOf({ pageKind: 'forum', publishedAt: null }, NOW)).toEqual({ score: 0.35, warnings: [WARNINGS.opinion, WARNINGS.undated] })
    expect(trustOf({ pageKind: 'vendor_comparison', publishedAt: '2023-01-01T00:00:00Z' }, NOW)).toEqual({ score: 0.05, warnings: [WARNINGS.competitor, WARNINGS.outdated] })
  })

  const page = { pageKind: 'official' as const, publishedAt: '2026-06-01T00:00:00Z', fetchedAt: NOW.toISOString() }

  it("warns about the company's own words except for price and features", () => {
    expect(cellWarnings('limitation', 'product', page, NOW)).toEqual([WARNINGS.ownWords])
    expect(cellWarnings('pricing', 'product', page, NOW)).toEqual([])
    expect(cellWarnings('whatItDoes', 'product', page, NOW)).toEqual([])
  })

  it("warns about a price that is not from the vendor's page, or was read long ago", () => {
    expect(cellWarnings('pricing', 'product', { ...page, pageKind: 'review' }, NOW)).toEqual([WARNINGS.price, WARNINGS.opinion])
    expect(cellWarnings('pricing', 'product', { ...page, fetchedAt: '2026-06-01T00:00:00Z' }, NOW)).toEqual([WARNINGS.outdated])
    expect(cellWarnings('pricing', 'technology', { ...page, pageKind: 'repository' }, NOW)).toEqual([])
  })

  it('never lets a competitor page support a differentiator', () => {
    const check = { quoteFound: true, verdict: 'SUPPORTS' as const }
    expect(supportsDifferentiator(check, 'official')).toBe(true)
    expect(supportsDifferentiator(check, 'forum')).toBe(true)
    expect(supportsDifferentiator(check, 'vendor_comparison')).toBe(false)
    expect(supportsDifferentiator({ ...check, verdict: 'PARTIAL' }, 'official')).toBe(false)
    expect(supportsDifferentiator({ ...check, quoteFound: false }, 'official')).toBe(false)
  })
})
