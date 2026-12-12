import { describe, expect, it } from 'vitest'
import { CONFIRM_OPTION, MAX_REPHRASE_ATTEMPTS, confirmRequest, interpretConfirmation, tidyRephrasing } from '@/domain/rephrase'
import { DecisionRequest } from '@/domain/schemas'

const base = {
  plainLanguage: '  An app that reminds patients.  ',
  components: [
    { id: 'reminder', label: 'Reminder', description: '' },
    { id: 'receptionist', label: 'Receptionist', description: '' },
    { id: 'reminder', label: 'Duplicate', description: '' },
  ],
  flow: [
    { from: 'receptionist', to: 'reminder', label: 'enters appointments in' },
    { from: 'receptionist', to: 'ghost', label: 'dangling' },
    { from: 'reminder', to: 'reminder', label: 'self loop' },
  ],
  glossary: [],
  assumptions: [],
}

describe('S1 helpers', () => {
  it('tidyRephrasing drops duplicate components and edges to unknown or identical components', () => {
    const r = tidyRephrasing(base)
    expect(r.components.map((c) => c.id)).toEqual(['reminder', 'receptionist'])
    expect(r.flow).toEqual([{ from: 'receptionist', to: 'reminder', label: 'enters appointments in' }])
    expect(r.plainLanguage).toBe('An app that reminds patients.')
  })

  it('confirmRequest is a valid decision with a confirm option, a different-rephrasing option, and a round-specific id', () => {
    const req = confirmRequest(base, 2)
    expect(DecisionRequest.safeParse(req).success).toBe(true)
    expect(req.decisionId).toBe('s1-confirm-2')
    expect(req.options.map((o) => o.id)).toEqual([CONFIRM_OPTION, 'B'])
    expect(req.options.filter((o) => o.recommended)).toHaveLength(1)
    expect(req.options[0].prefill).toBe(base.plainLanguage) // "Edit" starts from the rephrasing itself
    expect(MAX_REPHRASE_ATTEMPTS).toBe(5)
  })

  it('interpretConfirmation: only selecting the confirm option confirms; everything else is feedback', () => {
    expect(interpretConfirmation({ kind: 'select', optionId: 'A' })).toEqual({ confirmed: true })
    expect(interpretConfirmation({ kind: 'select', optionId: 'B' })).toMatchObject({ confirmed: false, feedback: expect.stringContaining('different') })
    expect(interpretConfirmation({ kind: 'edit', optionId: 'A', text: 'It is about X' })).toMatchObject({
      confirmed: false,
      feedback: expect.stringContaining('It is about X'),
    })
    expect(interpretConfirmation({ kind: 'other', text: 'Actually Y' })).toMatchObject({
      confirmed: false,
      feedback: expect.stringContaining('Actually Y'),
    })
  })
})
