import { describe, expect, it } from 'vitest'
import { answerProblem, autoAnswer, sanitizeSimulatedAnswer } from '@/domain/decisions'
import { DecisionRequest } from '@/domain/schemas'

const option = (id: string, recommended = false) => ({ id, title: id, explanation: '', example: '', recommended })
const request = (over: Partial<DecisionRequest> = {}): DecisionRequest => ({
  decisionId: 'd1',
  stage: 'dummy',
  question: 'Q?',
  context: '',
  options: [option('A'), option('B', true), option('C')],
  allowEdit: true,
  allowOther: true,
  ...over,
})

describe('autoAnswer', () => {
  it('takes the recommended option', () => {
    expect(autoAnswer(request())).toEqual({ kind: 'select', optionId: 'B' })
  })
  it('falls back to the first option when none is recommended', () => {
    const r = request({ options: [option('A'), option('B')] })
    expect(autoAnswer(r)).toEqual({ kind: 'select', optionId: 'A' })
  })
})

describe('answerProblem', () => {
  it('accepts select, edit and other', () => {
    expect(answerProblem(request(), { kind: 'select', optionId: 'A' })).toBeNull()
    expect(answerProblem(request(), { kind: 'edit', optionId: 'C', text: 'tweaked' })).toBeNull()
    expect(answerProblem(request(), { kind: 'other', text: 'my own' })).toBeNull()
  })
  it('rejects an unknown option id for select and edit', () => {
    expect(answerProblem(request(), { kind: 'select', optionId: 'Z' })).toMatch(/Unknown option/)
    expect(answerProblem(request(), { kind: 'edit', optionId: 'Z', text: 'x' })).toMatch(/Unknown option/)
  })
  it('rejects edit and other when the request does not allow them', () => {
    expect(answerProblem(request({ allowEdit: false }), { kind: 'edit', optionId: 'A', text: 'x' })).toMatch(/edited/)
    expect(answerProblem(request({ allowOther: false }), { kind: 'other', text: 'x' })).toMatch(/Other/)
  })
})

describe('sanitizeSimulatedAnswer', () => {
  it('keeps a valid answer and replaces an invalid one with the auto answer', () => {
    const ok = { kind: 'edit' as const, optionId: 'A', text: 'x' }
    expect(sanitizeSimulatedAnswer(request(), ok)).toEqual(ok)
    expect(sanitizeSimulatedAnswer(request(), { kind: 'select', optionId: 'nope' })).toEqual({ kind: 'select', optionId: 'B' })
  })
})
