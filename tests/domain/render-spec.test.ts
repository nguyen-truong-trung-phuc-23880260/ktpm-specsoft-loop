import { describe, expect, it } from 'vitest'
import { renderSections, renderSpec, type SpecData } from '@/domain/render-spec'
import type { Card } from '@/domain/schemas'

const card = (id: string, key: string, type: Card['type'], title: string, over: Partial<Card> = {}): Card => ({
  id, key, type, title, body: '', status: 'PROPOSED', stale: false, sourceIds: [], ...over,
})

const confirm = {
  decisionId: 's1-confirm-1', stage: 's1', question: 'Did I understand your idea correctly?', context: '',
  options: [
    { id: 'A', title: 'Yes', explanation: '', example: '', recommended: true },
    { id: 'B', title: 'No', explanation: '', example: '', recommended: false },
  ],
  allowEdit: true, allowOther: true,
}

describe('render-spec', () => {
  const data: SpecData = {
    cards: [
      card('b', 'G-1', 'goal', 'Fewer missed visits', { status: 'CONFIRMED' }),
      card('a', 'P-1', 'problem', 'Empty slots', { body: 'why', stale: true }),
    ],
    links: [],
  }

  it('always renders the 15 sections in order, with placeholders for what is not there yet', () => {
    const sections = renderSections({ cards: [], links: [] })
    expect(sections).toHaveLength(15)
    expect(sections[0].title).toBe('Summary')
    expect(sections[14].title).toBe('Decision history')
    expect(sections.every((s) => s.markdown === '_Not yet generated._')).toBe(true)
  })

  it('renders card-backed sections with their keys and is deterministic', () => {
    const md = renderSpec('Demo', data)
    expect(md).toContain('## 2. Problem, goals and success metrics\n\n- **P-1 Empty slots** (PROPOSED, stale): why')
    expect(md).toContain('- **G-1 Fewer missed visits** (CONFIRMED)')
    expect(renderSpec('Demo', { ...data, cards: [...data.cards].reverse() })).toBe(md)
  })

  it('shows the rephrasing, the features by priority, the open issues and the decision history', () => {
    const sections = renderSections({
      cards: [
        card('f1', 'F-1', 'feature', 'Waiting list', { data: { priority: 'could' } }),
        card('f2', 'F-2', 'feature', 'Reminder', { data: { priority: 'must' } }),
        card('f3', 'F-10', 'feature', 'Statistics'),
      ],
      links: [],
      rephrasing: { plainLanguage: 'An app that reminds patients.', confirmed: true, glossary: [{ term: 'no-show', definition: 'A missed visit.' }] },
      issues: [
        { id: 'i1', description: 'Who pays for the messages?', status: 'open' },
        { id: 'i2', description: 'Settled already', status: 'resolved' },
      ],
      decisions: [{ id: 'd1', stage: 's1', decidedBy: 'user', createdAt: '2026-01-01T00:00:00.000Z', request: confirm, answer: { kind: 'select', optionId: 'A' } }],
    })
    const markdown = (title: string) => sections.find((s) => s.title === title)!.markdown
    expect(markdown('Summary')).toContain('An app that reminds patients.')
    expect(markdown('Summary')).toContain('- **no-show**: A missed visit.')
    expect(markdown('Positioning and scope').split('\n').map((l) => l.split(' ')[1])).toEqual(['**F-2', '**F-1', '**F-10'])
    expect(markdown('Risks, assumptions and open issues')).toContain('Who pays for the messages?')
    expect(markdown('Risks, assumptions and open issues')).not.toContain('Settled already')
    expect(markdown('Decision history')).toBe('- S1: Did I understand your idea correctly? → Yes (user)')
  })
})

describe('the research section', () => {
  const cell = (status: 'VERIFIED' | 'UNSUPPORTED' | 'NONE', text = '', quote = '', warnings: string[] = []) => ({ status, text, quote, url: 'https://acme.example/p', warnings })
  const section = (cells: NonNullable<Parameters<typeof renderSections>[0]['research']>[number]['cells']) =>
    renderSections({ cards: [], links: [], research: [{ id: 'r1', name: 'Acme', kind: 'product', url: 'https://acme.example/', cells }] })[3].markdown

  it('writes checked cells with quote, page and warnings, and never states an unchecked one', () => {
    const md = section({
      whatItDoes: cell('VERIFIED', 'It sends reminders.', 'Acme sends reminders'),
      audience: cell('NONE'),
      pricing: cell('VERIFIED', 'It costs $9.', '$9 per month', ['May be out of date']),
      limitation: cell('UNSUPPORTED', 'It loses data.', 'data is lost'),
    })
    expect(md).toContain('Products:\n- **Acme** (https://acme.example/)')
    expect(md).toContain('  - What it does: It sends reminders. (quote: "Acme sends reminders", source: https://acme.example/p)')
    expect(md).toContain('Warnings: May be out of date.')
    expect(md).toContain('  - What its users or docs say is missing: not verified against its page')
    expect(md).not.toContain('loses data')
    expect(md).not.toContain('Who it is for')
  })

  it('keeps page text on one line, without raw HTML or remote images', () => {
    const md = section({
      whatItDoes: cell('VERIFIED', 'Fine.', 'line one\n## Injected ![x](https://evil.example/?d=1) <img src=x>'),
      audience: cell('NONE'),
      pricing: cell('NONE'),
      limitation: cell('NONE'),
    })
    expect(md).not.toMatch(/\n## Injected/)
    expect(md).not.toContain('<img')
    expect(md).not.toMatch(/(?<!\\)!\[/)
  })
})
