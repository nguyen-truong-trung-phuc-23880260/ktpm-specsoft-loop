import { describe, expect, it } from 'vitest'
import { renderSections, renderSpec } from '@/domain/render-spec'

describe('render-spec', () => {
  const data = {
    cards: [
      { id: 'b', type: 'research_question' as const, title: 'RQ', body: '', status: 'CONFIRMED' as const, stale: false, sourceIds: [] },
      { id: 'a', type: 'problem' as const, title: 'P', body: 'why', status: 'PROPOSED' as const, stale: true, sourceIds: [] },
    ],
    links: [],
    experiments: [],
  }

  it('always renders the 14 sections in order', () => {
    const sections = renderSections({ cards: [], links: [], experiments: [] })
    expect(sections).toHaveLength(14)
    expect(sections[0].title).toBe('Problem statement')
    expect(sections[13].title).toBe('Decision history')
  })

  it('renders card-backed sections and is deterministic', () => {
    const md = renderSpec('Demo', data)
    expect(md).toContain('## 1. Problem statement\n\n- **P** (PROPOSED, stale): why')
    expect(md).toContain('- **RQ** (CONFIRMED)')
    expect(renderSpec('Demo', { ...data, cards: [...data.cards].reverse() })).toBe(md)
  })
})
