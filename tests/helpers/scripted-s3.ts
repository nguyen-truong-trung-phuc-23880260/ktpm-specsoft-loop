import type { Extraction } from '@/domain/research'
import { hit, type FakeWeb } from './memory-research'
import { promptText } from './scripted-agents'

/** Two invented products, one technology, one page that can't be read and one competitor's page. */
export const HOME = 'https://remindly.example/'
export const PRICING = 'https://remindly.example/pricing'
/** Not readable. */
export const THREAD = 'https://www.reddit.com/r/clinics/comments/1/remindly'
export const PING = 'https://clinicping.example/'
/** Written by Remindly about ClinicPing. */
export const RIVAL = 'https://remindly.example/blog/clinicping-alternatives'
export const WAVE = 'https://docs.sendwave.example/limits'
export const COOKING = 'https://kitchen.example/pasta'
/** Not in any search result: the user adds it by link. */
export const NEWTOOL = 'https://newtool.example/pricing'

export function s3Web(): FakeWeb {
  return {
    results: {
      'appointment reminder software': [hit(HOME, { title: 'Remindly', score: 0.9 }), hit(PRICING, { title: 'Remindly pricing', score: 0.8 }), hit(PING, { title: 'ClinicPing' })],
      'reminder app complaints': [hit(THREAD, { title: 'Anyone using Remindly?' }), hit(RIVAL, { title: 'ClinicPing alternatives' }), hit(`${HOME}?utm_source=ad`, { title: 'Remindly' })],
      'sms gateway api': [hit(WAVE, { title: 'Limits | Sendwave docs' }), hit(COOKING, { title: 'Pasta for one' }), hit('http://localhost:3000/admin', { title: 'Admin' })],
    },
    pages: {
      [HOME]: { title: 'Remindly', text: "Remindly sends SMS reminders to patients of small clinics before each appointment. Remindly is built for practices with one to five doctors. Patients can't reschedule by replying to a message." },
      [PRICING]: { title: 'Remindly pricing', text: 'Remindly pricing. Starter costs $29 per month and includes 500 text messages.' },
      [PING]: { title: 'ClinicPing', text: 'ClinicPing phones and texts every patient who has an appointment tomorrow. ClinicPing plans start at €19 per month for one location.' },
      [RIVAL]: { title: 'ClinicPing alternatives', text: 'Why choose us over ClinicPing. ClinicPing charges $99 per month and is hard to set up.' },
      [WAVE]: {
        title: 'Limits | Sendwave docs',
        text: 'Sendwave is an SMS gateway service for developers. Use Sendwave when your app must send text messages from code. Each message costs $0.0079. Accounts are limited to 10 messages per second.',
      },
      [NEWTOOL]: { title: 'NewTool pricing', text: 'NewTool sends appointment reminders by SMS for clinics. NewTool costs $12 per month for one doctor.' },
    },
  }
}

const SCREENING: Record<string, { subjectName: string; subjectKind: 'product' | 'technology'; relevance: number }> = {
  [HOME]: { subjectName: 'Remindly', subjectKind: 'product', relevance: 3 },
  [PRICING]: { subjectName: 'Remindly', subjectKind: 'product', relevance: 3 },
  [THREAD]: { subjectName: 'remindly', subjectKind: 'product', relevance: 3 },
  [PING]: { subjectName: 'ClinicPing', subjectKind: 'product', relevance: 3 },
  [RIVAL]: { subjectName: 'ClinicPing', subjectKind: 'product', relevance: 2 },
  [WAVE]: { subjectName: 'Sendwave', subjectKind: 'technology', relevance: 3 },
  [NEWTOOL]: { subjectName: 'NewTool', subjectKind: 'product', relevance: 3 },
  [COOKING]: { subjectName: '', subjectKind: 'product', relevance: 0 },
}

/** The id the extractor's prompt gave the page at `url` ('' when the page is not in it). */
export type PageId = (url: string) => string

const none = { text: '', quote: '', page: '' }

export function extractionFor(subject: string, id: PageId): Extraction {
  const cell = (text: string, quote: string, url: string) => ({ text, quote, page: id(url) })
  if (subject === 'Remindly') {
    return {
      whatItDoes: cell('It sends text message reminders to patients before their appointment.', 'Remindly sends SMS reminders to patients of small clinics before each appointment', HOME),
      audience: cell('It is made for practices with one to five doctors.', 'built for practices with one to five doctors', HOME),
      pricing: cell('The Starter plan costs $29 a month.', 'Starter costs $29 per month', PRICING),
      limitation: cell('Patients cannot reschedule by replying.', "Patients can't reschedule by replying to a message", HOME),
    }
  }
  if (subject === 'ClinicPing') {
    return {
      whatItDoes: cell('It phones and texts patients the day before.', 'ClinicPing phones and texts every patient who has an appointment tomorrow', PING),
      audience: none,
      pricing: cell('Plans start at €19 a month.', 'plans start at €19 per month', PING),
      limitation: none,
    }
  }
  if (subject === 'Sendwave') {
    return {
      whatItDoes: cell('It is a service that sends text messages for developers.', 'Sendwave is an SMS gateway service for developers', WAVE),
      audience: cell('It fits when an app has to send text messages itself.', 'when your app must send text messages from code', WAVE),
      pricing: cell('Each message costs $0.0079.', 'Each message costs $0.0079', WAVE),
      limitation: cell('It sends at most 10 messages a second.', 'Accounts are limited to 10 messages per second', WAVE),
    }
  }
  return {
    whatItDoes: cell('It sends appointment reminders by SMS.', 'NewTool sends appointment reminders by SMS for clinics', NEWTOOL),
    audience: none,
    pricing: cell('It costs $12 a month for one doctor.', 'NewTool costs $12 per month', NEWTOOL),
    limitation: none,
  }
}

export type S3Script = {
  /** Replaces the default extraction of a subject when it returns something. */
  extraction?: (subject: string, id: PageId) => Partial<Extraction> | undefined
  verdict?: string
  queries?: { text: string; purpose: string; forCardId?: string; why: string }[]
}

const pagesIn = (prompt: string) => [...prompt.matchAll(/<page id="([^"]+)" url="([^"]+)">/g)].map(([, id, url]) => ({ id, url }))

/** Plays the four S3 agents. Returns null for prompts that are not theirs, so it composes with the S1/S2 script. */
export function scriptedS3(options: S3Script = {}) {
  const seen = { screenerPrompts: [] as string[], extractorPrompts: [] as string[], verifierPrompts: [] as string[] }
  const respond = (promptJson: string): unknown | null => {
    const { system, user } = promptText(promptJson)
    if (system.includes('You are the QUERY PLANNER')) {
      return {
        queries: options.queries ?? [
          { text: 'appointment reminder software', purpose: 'product', forCardId: 'c1', why: 'the product category' },
          { text: 'Appointment Reminder Software', purpose: 'product', why: 'a duplicate' },
          { text: 'reminder app complaints', purpose: 'complaint', forCardId: 'nope', why: 'what is missing' },
          { text: 'sms gateway api', purpose: 'technology', why: 'sending messages' },
        ],
      }
    }
    if (system.includes('You are the SCREENER')) {
      seen.screenerPrompts.push(user)
      return { results: pagesIn(user).map(({ id, url }) => ({ id, ...SCREENING[url], reason: 'scripted' })) }
    }
    if (system.includes('You are the EXTRACTOR')) {
      seen.extractorPrompts.push(user)
      const subject = /Subject: (.*)/.exec(user)![1]
      const id: PageId = (url) => pagesIn(user).find((p) => p.url === url)?.id ?? ''
      return { ...extractionFor(subject, id), ...options.extraction?.(subject, id) }
    }
    if (system.includes('You are the VERIFIER')) {
      seen.verifierPrompts.push(user)
      const checks = JSON.parse(user.slice(user.indexOf('Checks:\n') + 'Checks:\n'.length)) as { id: string }[]
      return { checks: checks.map((c) => ({ id: c.id, verdict: options.verdict ?? 'SUPPORTS', rationale: 'scripted' })) }
    }
    return null
  }
  return { respond, seen }
}
