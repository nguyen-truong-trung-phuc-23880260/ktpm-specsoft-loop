import { describe, expect, it } from 'vitest'
import { parseBlocks, parseSpans } from '@/lib/spec-markdown'

describe('the spec page reader', () => {
  it('reads headings, nested lists, tables and paragraphs', () => {
    expect(parseBlocks('### F-1 Reminder\n\n- a\n  - b\n\n| x | y |\n| --- | --- |\n| 1 \\| 2 | **none** |\nProducts:')).toEqual([
      { kind: 'heading', text: 'F-1 Reminder' },
      { kind: 'list', items: [{ depth: 0, text: 'a' }, { depth: 1, text: 'b' }] },
      { kind: 'table', head: ['x', 'y'], rows: [['1 | 2', '**none**']] },
      { kind: 'paragraph', text: 'Products:' },
    ])
  })

  it('marks bold, unchecked notes and links, and undoes the escaping', () => {
    expect(parseSpans('**FR-1 A** costs &lt;$9 (source: https://a.example/p?x=1) _(not verified)_')).toEqual([
      { kind: 'bold', text: 'FR-1 A' },
      { kind: 'text', text: ' costs <$9 (source: ' },
      { kind: 'link', text: 'https://a.example/p?x=1', url: 'https://a.example/p?x=1' },
      { kind: 'text', text: ') ' },
      { kind: 'italic', text: '(not verified)' },
    ])
    expect(parseSpans('_Not yet generated._')).toEqual([{ kind: 'italic', text: 'Not yet generated.' }])
  })

  it('links nothing but web addresses', () => {
    expect(parseSpans('javascript:alert(1) [x](data:text/html,y)').every((s) => s.kind === 'text')).toBe(true)
  })
})
