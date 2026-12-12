import { describe, expect, it } from 'vitest'
import {
  answerProblem,
  autoAnswer,
  autoBatchAnswer,
  batchAnswerProblem,
  resolveBatch,
  sanitizeSimulatedAnswer,
  sanitizeSimulatedBatch,
} from '@/domain/decisions'
import { DecisionRequest, type BatchDecisionRequest } from '@/domain/schemas'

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

// Batches (M3)
const single = (id: string): DecisionRequest => ({
  decisionId: id,
  stage: 's2',
  question: `Question ${id}?`,
  context: '',
  options: [
    { id: 'A', title: 'a', explanation: '', example: '', recommended: true },
    { id: 'B', title: 'b', explanation: '', example: '' , recommended: false },
  ],
  allowEdit: true,
  allowOther: false,
})
const batch: BatchDecisionRequest = {
  decisionId: 'batch',
  stage: 's2',
  title: 't',
  context: '',
  items: [single('q1'), single('q2')],
  assumed: [{ request: single('q3'), answer: { kind: 'select', optionId: 'A' } }],
}

describe('batch decisions', () => {
  it('auto answers every open question with its recommended option', () => {
    expect(autoBatchAnswer(batch).answers.map((a) => [a.decisionId, a.answer])).toEqual([
      ['q1', { kind: 'select', optionId: 'A' }],
      ['q2', { kind: 'select', optionId: 'A' }],
    ])
  })

  it('accepts a complete batch, with or without an override of an assumed answer', () => {
    const base = autoBatchAnswer(batch)
    expect(batchAnswerProblem(batch, base)).toBeNull()
    expect(batchAnswerProblem(batch, { answers: [...base.answers, { decisionId: 'q3', answer: { kind: 'select', optionId: 'B' } }] })).toBeNull()
  })

  it('rejects missing, unknown, duplicate and invalid answers', () => {
    const a = (decisionId: string, optionId = 'A') => ({ decisionId, answer: { kind: 'select' as const, optionId } })
    expect(batchAnswerProblem(batch, { answers: [a('q1')] })).toMatch(/Missing an answer for: q2/)
    expect(batchAnswerProblem(batch, { answers: [a('q1'), a('q2'), a('zzz')] })).toMatch(/Unknown question/)
    expect(batchAnswerProblem(batch, { answers: [a('q1'), a('q1'), a('q2')] })).toMatch(/twice/)
    expect(batchAnswerProblem(batch, { answers: [a('q1'), a('q2', 'Z')] })).toMatch(/q2: Unknown option/)
    expect(batchAnswerProblem(batch, { answers: [a('q1'), { decisionId: 'q2', answer: { kind: 'other', text: 'x' } }] })).toMatch(/Other/)
  })

  it('resolveBatch: the user decides open questions; assumed ones stay "auto" unless overridden', () => {
    const answers = [
      { decisionId: 'q1', answer: { kind: 'select' as const, optionId: 'B' } },
      { decisionId: 'q2', answer: { kind: 'select' as const, optionId: 'A' } },
    ]
    const plain = resolveBatch(batch, { answers }, 'user')
    expect(plain.map((r) => [r.decisionId, r.decidedBy])).toEqual([['q1', 'user'], ['q2', 'user'], ['q3', 'auto']])

    const changed = resolveBatch(batch, { answers: [...answers, { decisionId: 'q3', answer: { kind: 'select', optionId: 'B' } }] }, 'user')
    expect(changed.find((r) => r.decisionId === 'q3')).toMatchObject({ answer: { optionId: 'B' }, decidedBy: 'user' })
  })

  it('sanitizeSimulatedBatch repairs skipped and invented answers instead of failing', () => {
    const fixed = sanitizeSimulatedBatch(batch, { answers: [{ decisionId: 'q1', answer: { kind: 'select', optionId: 'Z' } }] })
    expect(fixed.answers).toEqual([
      { decisionId: 'q1', answer: { kind: 'select', optionId: 'A' } },
      { decisionId: 'q2', answer: { kind: 'select', optionId: 'A' } },
    ])
  })
})
