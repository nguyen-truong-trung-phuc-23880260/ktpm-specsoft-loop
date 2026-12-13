import { describe, expect, it } from 'vitest'
import { checkPatch, previewPatch, resolvePatch, SpecPatch, type PatchOp, type PatchState } from '@/domain/patch'
import type { Card, CardType } from '@/domain/schemas'

const card = (id: string, key: string, type: CardType, data?: unknown): Card => ({
  id,
  key,
  type,
  title: key,
  body: `body of ${key}`,
  data,
  status: 'PROPOSED',
  stale: false,
  sourceIds: [],
})

const state: PatchState = {
  cards: [card('p', 'P-1', 'problem'), card('f', 'F-1', 'feature', { priority: 'must' })],
  links: [{ id: 'l1', fromCardId: 'f', toCardId: 'p', relation: 'addresses' }],
}
const check = (...ops: PatchOp[]) => checkPatch(state, { ops })

describe('spec patches', () => {
  it('lets cards be named by key, and keeps refs and unknown names', () => {
    const patch = resolvePatch(state.cards, {
      ops: [
        { op: 'update_card', cardId: 'f-1', body: 'x' },
        { op: 'add_link', from: 'new1', to: 'P-1', relation: 'addresses' },
        { op: 'remove_card', cardId: 'F-9' },
      ],
    })
    expect(patch.ops).toMatchObject([{ cardId: 'f' }, { from: 'new1', to: 'p' }, { cardId: 'F-9' }])
  })

  it('accepts a patch that fits', () => {
    expect(
      check(
        { op: 'add_card', ref: 'new1', type: 'feature', title: 'Email', body: 'Remind by email' },
        { op: 'add_link', from: 'new1', to: 'p', relation: 'addresses' },
        { op: 'update_card', cardId: 'f', data: { priority: 'should' } },
        { op: 'remove_link', linkId: 'l1' },
      ),
    ).toEqual([])
  })

  it('refuses unknown cards and links, data that does not fit, and more than 20 operations', () => {
    expect(check({ op: 'update_card', cardId: 'nope', body: 'x' })[0]).toContain('no card "nope"')
    expect(check({ op: 'remove_link', linkId: 'l9' })[0]).toContain('no link')
    expect(check({ op: 'update_card', cardId: 'f', data: { priority: 'soon' } })[0]).toContain('priority')
    expect(check({ op: 'update_card', cardId: 'f', data: { colour: 'red' } })[0]).toContain('no data field colour')
    expect(check({ op: 'update_card', cardId: 'p', data: { priority: 'must' } })[0]).toContain('leave it out')
    expect(check({ op: 'add_card', ref: 'n', type: 'requirement', title: 't', body: 'b' })[0]).toContain('requirement')
    expect(check({ op: 'update_card', cardId: 'f' })[0]).toContain('nothing to change')
    expect(check({ op: 'add_link', from: 'f', to: 'p', relation: 'addresses' })[0]).toContain('already exists')
    expect(check({ op: 'remove_card', cardId: 'p' }, { op: 'add_link', from: 'f', to: 'p', relation: 'depends_on' })[0]).toContain('no card "p"')
    const many = Array.from({ length: 21 }, () => ({ op: 'remove_link' as const, linkId: 'l1' }))
    expect(SpecPatch.safeParse({ ops: many }).success).toBe(false)
  })

  it('shows before and after, and which other cards may be affected', () => {
    const preview = previewPatch(state, {
      ops: [
        { op: 'update_card', cardId: 'p', title: 'P-1', body: 'new problem' },
        { op: 'add_card', ref: 'n', type: 'feature', title: 'Email', body: 'b' },
        { op: 'add_link', from: 'n', to: 'p', relation: 'addresses' },
      ],
    })
    expect(preview.changes).toEqual([
      { kind: 'update', key: 'P-1', title: 'P-1', fields: [{ field: 'body', before: 'body of P-1', after: 'new problem' }] },
      { kind: 'add', cardType: 'feature', title: 'Email', body: 'b', data: '{"priority":"undecided"}' },
      { kind: 'link', action: 'add', from: 'new: Email', to: 'P-1', relation: 'addresses' },
    ])
    expect(preview.alsoAffects).toEqual(['F-1'])
  })

  it('leaves out an update that changes nothing', () => {
    expect(previewPatch(state, { ops: [{ op: 'update_card', cardId: 'f', body: 'body of F-1' }] }).changes).toEqual([])
  })
})
