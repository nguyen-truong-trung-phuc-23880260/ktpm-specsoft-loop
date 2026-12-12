import { z } from 'zod'
import { EvidenceVerdict } from './schemas'

/**
 * Web pages as evidence (planning/05-agents-tools-judges.md, "Evidence checking"): which addresses we
 * read, what kind of page each is and how far to trust it. All of it is code, not a model's opinion.
 */

export const SubjectKind = z.enum(['product', 'technology'])
export type SubjectKind = z.infer<typeof SubjectKind>

export const PageKind = z.enum(['official', 'docs', 'repository', 'review', 'forum', 'news', 'vendor_comparison', 'other'])
export type PageKind = z.infer<typeof PageKind>

/** One search result. */
export const PageHit = z.object({
  url: z.string(),
  title: z.string(),
  snippet: z.string(),
  /** ISO date, or null when the provider found none. */
  publishedAt: z.string().nullable(),
  score: z.number(),
})
export type PageHit = z.infer<typeof PageHit>

/** The text of a page that could be read. */
export const PageText = z.object({ url: z.string(), title: z.string(), text: z.string() })
export type PageText = z.infer<typeof PageText>

const TRACKING = /^(utm_[a-z_]+|gclid|dclid|fbclid|msclkid|yclid|mc_cid|mc_eid|igshid|ref|ref_src|ref_url|_hsenc|_hsmi|srsltid)$/i

/** One spelling per page: no fragment, no tracking parameters, no trailing slash. */
export function normalizeUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return raw.trim()
  }
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key)
  if (url.pathname !== '/') url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  return url.toString()
}

/** Only public web addresses are read, also when a user gives the link. */
export function isAllowedUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username || url.password || raw.length > 2000) return false
  const host = url.hostname.replace(/\.$/, '')
  // The URL parser turns every way of writing an IPv4 address into the dotted form; IPv6 keeps its brackets.
  if (host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)) return false
  if (!host.includes('.') || /(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(host)) return false
  return true
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '').replace(/\.$/, '')
  } catch {
    return ''
  }
}

/** Merges results for the same page; `url` comes out normalized. */
export function dedupePages(hits: PageHit[]): PageHit[] {
  const byPage = new Map<string, PageHit>()
  for (const hit of hits) {
    const url = normalizeUrl(hit.url)
    const key = url.replace(/^https?:\/\/(www\.)?/, '')
    const known = byPage.get(key)
    if (!known) {
      byPage.set(key, { ...hit, url })
      continue
    }
    byPage.set(key, {
      ...known,
      snippet: hit.snippet.length > known.snippet.length ? hit.snippet : known.snippet,
      publishedAt: known.publishedAt ?? hit.publishedAt,
      score: Math.max(known.score, hit.score),
    })
  }
  return [...byPage.values()]
}

const REPOSITORY_HOSTS = ['github.com', 'gitlab.com', 'bitbucket.org', 'npmjs.com', 'pypi.org', 'crates.io', 'packagist.org', 'rubygems.org', 'nuget.org', 'mvnrepository.com', 'hub.docker.com', 'sourceforge.net']
const REVIEW_HOSTS = ['g2.com', 'capterra.com', 'trustpilot.com', 'getapp.com', 'softwareadvice.com', 'trustradius.com', 'producthunt.com']
const FORUM_HOSTS = ['reddit.com', 'stackoverflow.com', 'stackexchange.com', 'superuser.com', 'serverfault.com', 'news.ycombinator.com', 'quora.com']
const NEWS_HOSTS = ['techcrunch.com', 'theverge.com', 'wired.com', 'reuters.com', 'bbc.com', 'bbc.co.uk', 'nytimes.com', 'venturebeat.com', 'zdnet.com', 'infoworld.com', 'arstechnica.com', 'theregister.com']

const hostIn = (host: string, list: string[]) => list.some((h) => host === h || host.endsWith(`.${h}`))

/** "X alternatives", "X vs Y", "best N tools". */
const COMPARISON = /\b(alternatives?|versus|vs\.?|compared|comparison)\b|\b(best|top)\s+\d+\b|\b(best|top)\b[^|:]{0,60}\b(tools?|apps?|software|platforms?|services?|solutions?|systems?)\b/i
const COMPARISON_PATH = /(^|\/)(best|top)-|alternatives|-vs-|\/vs\/|\/compare(\/|$)/i

/** Words too common to identify a company by. */
const GENERIC = new Set(['appointment', 'reminder', 'calendar', 'online', 'cloud', 'open', 'free', 'smart', 'easy', 'simple', 'health', 'clinic', 'patient', 'booking', 'schedule', 'email', 'text', 'message', 'mobile'])

/** Is this host the subject's own domain? */
function isOwnDomain(host: string, name: string): boolean {
  const plain = name.toLowerCase().replace(/\(.*?\)/g, ' ').trim()
  const words = plain.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (words.length === 0) return false
  const slug = words.join('')
  const labels = host.split('.')
  const twoLevel = labels.length > 2 && labels.at(-1)!.length === 2 && ['co', 'com', 'net', 'org', 'gov', 'ac'].includes(labels.at(-2)!)
  const registrable = labels.slice(twoLevel ? -3 : -2).join('.')
  const bare = registrable.split('.')[0].replace(/-/g, '')

  if (plain.replace(/\s+/g, '') === registrable || bare === slug) return true
  if (['get', 'use', 'try', 'join'].some((p) => bare === p + slug) || ['app', 'hq', 'io', 'ai'].some((s) => bare === slug + s)) return true
  if (words.length === 1) return false
  // "Twilio SMS" is on twilio.com; "Google Calendar" is on calendar.google.com.
  return (bare === words[0] && words[0].length >= 4 && !GENERIC.has(words[0])) || words.every((w) => labels.includes(w))
}

/**
 * Kind of a page, from its address and title. `otherSubjects` are the other products found: a page on
 * one of their domains was written by a competitor.
 */
export function classifyPage(page: { url: string; title: string }, subject: { name: string }, otherSubjects: string[] = []): PageKind {
  const host = domainOf(page.url)
  let path = ''
  try {
    path = new URL(page.url).pathname.toLowerCase()
  } catch {
    return 'other'
  }
  if (hostIn(host, FORUM_HOSTS) || /^(forum|forums|community|discuss)\./.test(host)) return 'forum'
  if (REPOSITORY_HOSTS.includes(host)) return 'repository'
  if (COMPARISON.test(page.title) || COMPARISON_PATH.test(path)) return 'vendor_comparison'
  if (hostIn(host, REVIEW_HOSTS)) return 'review'
  if (isOwnDomain(host, subject.name)) {
    return /^(docs|developers?|help|support)\./.test(host) || /\/(docs|documentation|help)(\/|$)/.test(path) ? 'docs' : 'official'
  }
  if (otherSubjects.some((name) => isOwnDomain(host, name))) return 'vendor_comparison'
  if (hostIn(host, NEWS_HOSTS) || /\/news\//.test(path)) return 'news'
  return 'other'
}

export const Trust = z.object({ score: z.number(), warnings: z.array(z.string()) })
export type Trust = z.infer<typeof Trust>

export const WARNINGS = {
  ownWords: "The company's own words",
  competitor: 'Written by a competitor or to sell',
  opinion: "One person's opinion",
  price: "Price not from the vendor's own page",
  outdated: 'May be out of date',
  undated: 'No date',
} as const

const BASE_SCORE: Record<PageKind, number> = {
  official: 0.9,
  docs: 0.9,
  repository: 0.8,
  news: 0.6,
  review: 0.6,
  other: 0.5,
  forum: 0.4,
  vendor_comparison: 0.25,
}

const DAY = 24 * 60 * 60 * 1000
const OLD_PAGE_MS = 2 * 365 * DAY
const OLD_PRICE_MS = 90 * DAY

/** A score from the page kind and its age, used for sorting and warnings, not as a verdict. */
export function trustOf(page: { pageKind: PageKind; publishedAt: string | null }, now: Date): Trust {
  const warnings: string[] = []
  let score = BASE_SCORE[page.pageKind]
  if (page.pageKind === 'vendor_comparison') warnings.push(WARNINGS.competitor)
  if (page.pageKind === 'forum' || page.pageKind === 'review') warnings.push(WARNINGS.opinion)
  if (!page.publishedAt) {
    warnings.push(WARNINGS.undated)
    score -= 0.05
  } else if (now.getTime() - Date.parse(page.publishedAt) > OLD_PAGE_MS) {
    warnings.push(WARNINGS.outdated)
    score -= 0.2
  }
  return { score: Math.round(score * 100) / 100, warnings }
}

/** The warnings of one table cell: those of its page, plus those that depend on what is claimed. */
export function cellWarnings(
  cell: 'whatItDoes' | 'audience' | 'pricing' | 'limitation',
  subjectKind: SubjectKind,
  page: { pageKind: PageKind; publishedAt: string | null; fetchedAt: string },
  now: Date,
): string[] {
  const warnings = [...trustOf(page, now).warnings]
  const vendor = page.pageKind === 'official' || page.pageKind === 'docs'
  if (vendor && cell !== 'pricing' && cell !== 'whatItDoes') warnings.unshift(WARNINGS.ownWords)
  if (cell === 'pricing') {
    // A library's repository is where its own licence is stated.
    if (!vendor && !(subjectKind === 'technology' && page.pageKind === 'repository')) warnings.unshift(WARNINGS.price)
    if (now.getTime() - Date.parse(page.fetchedAt) > OLD_PRICE_MS && !warnings.includes(WARNINGS.outdated)) warnings.push(WARNINGS.outdated)
  }
  return warnings
}

/** A company's page about its rivals is advertising: it never supports a differentiator. */
export function supportsDifferentiator(check: { quoteFound: boolean; verdict: z.infer<typeof EvidenceVerdict> }, pageKind: PageKind): boolean {
  return check.quoteFound && check.verdict === 'SUPPORTS' && pageKind !== 'vendor_comparison'
}
