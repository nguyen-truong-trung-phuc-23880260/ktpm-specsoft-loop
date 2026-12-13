import { describe, expect, it } from 'vitest'
import { acceptedEdits, applyProse, editProblem, proseTargets } from '@/domain/prose'
import type { Card } from '@/domain/schemas'

const card = (id: string, body: string, over: Partial<Card> = {}): Card => ({
  id, key: id.toUpperCase(), type: 'goal', title: id, body, status: 'PROPOSED', stale: false, sourceIds: [], ...over,
})

const FROM = 'The clinic must send 1 reminder for FR-1, and it is not sent twice, as "the rule" at https://a.example/x says.'

describe('the editor guard', () => {
  it('accepts a rewording that keeps the facts', () => {
    expect(editProblem(FROM, 'For FR-1 the clinic must send 1 reminder. It is not sent twice, as "the rule" at https://a.example/x says.')).toBeNull()
  })

  it.each([
    ['a card key', FROM.replace('FR-1', 'FR-2')],
    ['a number', FROM.replace('1 reminder', '2 reminder')],
    ['a link', FROM.replace('https://a.example/x', 'https://a.example/y')],
    ['a quote', FROM.replace('"the rule"', 'the rule')],
    ['a "not"', FROM.replace('not sent', 'sent')],
    ['a "must" or "may"', FROM.replace('must', 'may')],
    ['a number word', FROM.replace('twice', 'again')],
  ])('refuses an edit that changes %s', (name, to) => {
    expect(editProblem(FROM, to)).toBe(`it adds or removes ${name}`)
  })

  it('refuses a much shorter, much longer, empty or vaguer text', () => {
    expect(editProblem(FROM, '')).toBe('it is empty')
    expect(editProblem(FROM, 'Send it.')).toBe('it changes the length too much')
    expect(editProblem(FROM, `${FROM} ${FROM}`)).toBe('it changes the length too much')
    expect(editProblem('The receptionist sees the list of visits for the day.', 'The receptionist easily sees the list of visits for the day.')).toBe('it adds a vague word')
  })

  it('leaves confirmed, missing and short cards and requirements alone', () => {
    const body = 'A patient gets a message on the evening before the visit.'
    const cards = [
      card('a', body),
      card('b', body, { status: 'CONFIRMED' }),
      card('c', body, { status: 'MISSING' }),
      card('d', 'Too short.'),
      card('e', body, { type: 'requirement' }),
    ]
    expect(proseTargets(cards).map((c) => c.id)).toEqual(['a'])
  })

  it('keeps the edits that pass, and applies them only while the card says the same', () => {
    const targets = new Map([['t1', card('a', 'The patient does get a message before the visit starts.')], ['t2', card('b', FROM)]])
    const { edits, rejected } = acceptedEdits(
      { edits: [{ id: 't1', text: 'Before the visit starts, the patient does get a message.' }, { id: 't2', text: 'Send 5 reminders.' }, { id: 't9', text: 'x' }] },
      targets,
    )
    expect(edits).toEqual([{ cardId: 'a', from: 'The patient does get a message before the visit starts.', to: 'Before the visit starts, the patient does get a message.' }])
    expect(rejected.map((r) => r.key)).toEqual(['B'])

    const original = targets.get('t1')!
    expect(applyProse([original], edits)[0].body).toBe(edits[0].to)
    expect(applyProse([{ ...original, body: 'The user rewrote it.' }], edits)[0].body).toBe('The user rewrote it.')
    expect(applyProse([{ ...original, status: 'CONFIRMED' }], edits)[0].body).toBe(original.body)
  })
})
