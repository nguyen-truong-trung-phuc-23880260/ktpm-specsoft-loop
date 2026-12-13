import { describe, expect, it } from 'vitest'
import { CardType, CardStatus } from '@/domain/schemas'
import type { DecisionRequest } from '@/domain/schemas'
import { CARD_TYPE_ORDER, STATUS_STYLE } from '@/lib/card-style'
import { describeAnswer, draftFromAnswer, draftToAnswer, editPrefill, initialDraft, pickOption, pickOther, startEdit } from '@/lib/decision-draft'
import { gridLayout, layeredLayout } from '@/lib/graph-layout'

const request: DecisionRequest = {
  decisionId: 'd',
  stage: 's2',
  question: 'Q?',
  context: '',
  options: [
    { id: 'A', title: 'First', explanation: 'Because', example: '', recommended: false },
    { id: 'B', title: 'Second', explanation: 'Since', example: '', recommended: true, prefill: 'The full clarified statement.' },
  ],
  allowEdit: true,
  allowOther: true,
}

describe('decision drafts', () => {
  it('preselects the recommended option, so agreeing needs one click', () => {
    expect(draftToAnswer(initialDraft(request))).toEqual({ answer: { kind: 'select', optionId: 'B' } })
  })

  it('editing starts from the option\'s prefill, else "title: explanation"', () => {
    expect(editPrefill(request, 'B')).toBe('The full clarified statement.')
    expect(editPrefill(request, 'A')).toBe('First: Because')
    const d = startEdit(request, initialDraft(request), 'A')
    expect(d.editText).toBe('First: Because')
    expect(draftToAnswer({ ...d, editText: '  my version ' })).toEqual({ answer: { kind: 'edit', optionId: 'A', text: 'my version' } })
  })

  it('refuses an empty edit or an empty "Other"', () => {
    expect(draftToAnswer({ ...startEdit(request, initialDraft(request), 'A'), editText: '   ' })).toHaveProperty('error')
    expect(draftToAnswer(pickOther(initialDraft(request)))).toHaveProperty('error')
    expect(draftToAnswer({ ...pickOther(initialDraft(request)), otherText: 'mine' })).toEqual({ answer: { kind: 'other', text: 'mine' } })
  })

  it('round-trips an existing answer and describes it', () => {
    for (const answer of [
      { kind: 'select' as const, optionId: 'A' },
      { kind: 'edit' as const, optionId: 'B', text: 'tweaked' },
      { kind: 'other' as const, text: 'mine' },
    ]) {
      expect(draftToAnswer(draftFromAnswer(request, answer))).toEqual({ answer })
    }
    expect(describeAnswer(request, { kind: 'select', optionId: 'B' })).toBe('B. Second')
    expect(describeAnswer(request, { kind: 'edit', optionId: 'A', text: 'x' })).toBe('A. First (edited: x)')
    expect(describeAnswer(request, { kind: 'other', text: 'mine' })).toBe('mine')
    expect(draftToAnswer(pickOption(initialDraft(request), 'A'))).toEqual({ answer: { kind: 'select', optionId: 'A' } })
  })
})

describe('layeredLayout', () => {
  it('puts a node one column right of everything that points at it, and stacks nodes of one column', () => {
    const p = layeredLayout(['a', 'b', 'c', 'd'], [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
      { from: 'a', to: 'd' },
    ])
    expect(p.a.x).toBe(0)
    expect(p.b.x).toBe(240)
    expect(p.c.x).toBe(480)
    expect(p.d.x).toBe(240)
    expect(p.b.y).not.toBe(p.d.y)
  })

  it('keeps boxes of different heights from overlapping', () => {
    const height = (id: string) => (id === 'a' ? 300 : 80)
    const column = layeredLayout(['a', 'b'], [], { x: 240, y: 0 }, height)
    expect(column.b.y).toBeGreaterThan(300)

    const grid = gridLayout(['a', 'b', 'c'], height, 2)
    expect(grid.a.y).toBe(grid.b.y)
    expect(grid.b.x).toBeGreaterThan(grid.a.x)
    expect(grid.c.x).toBe(grid.a.x)
    expect(grid.c.y).toBeGreaterThan(300)
  })

  it('survives cycles and edges to unknown nodes', () => {
    const p = layeredLayout(['a', 'b'], [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'a' },
      { from: 'a', to: 'ghost' },
      { from: 'a', to: 'a' },
    ])
    expect(Object.keys(p)).toEqual(['a', 'b'])
    expect(Number.isFinite(p.a.x + p.b.x)).toBe(true)
  })
})

describe('card style', () => {
  it('has a style for every status and a group for every card type', () => {
    for (const s of CardStatus.options) expect(STATUS_STYLE[s]).toBeDefined()
    expect(CARD_TYPE_ORDER.map((t) => t.type).sort()).toEqual([...CardType.options].sort())
  })
})
