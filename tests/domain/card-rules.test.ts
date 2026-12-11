import { describe, expect, it } from 'vitest'
import { assertStatusChange, CardRuleError, initialStatus, statusAfterEdit } from '@/domain/card-rules'

describe('card status rules', () => {
  it('user cards start CONFIRMED, system cards PROPOSED', () => {
    expect(initialStatus('user')).toBe('CONFIRMED')
    expect(initialStatus('system')).toBe('PROPOSED')
  })

  it('the system can never set CONFIRMED', () => {
    expect(() => assertStatusChange('system', 'PROPOSED', 'CONFIRMED')).toThrow(CardRuleError)
    expect(() => assertStatusChange('user', 'PROPOSED', 'CONFIRMED')).not.toThrow()
  })

  it('the system cannot downgrade a CONFIRMED card', () => {
    expect(() => assertStatusChange('system', 'CONFIRMED', 'UNSUPPORTED')).toThrow(CardRuleError)
  })

  it('system may flag non-confirmed cards', () => {
    expect(() => assertStatusChange('system', 'PROPOSED', 'AMBIGUOUS')).not.toThrow()
  })

  it('a user edit confirms; a system edit of a CONFIRMED card is refused', () => {
    expect(statusAfterEdit('user', 'AMBIGUOUS')).toBe('CONFIRMED')
    expect(statusAfterEdit('system', 'PROPOSED')).toBe('PROPOSED')
    expect(() => statusAfterEdit('system', 'CONFIRMED')).toThrow(CardRuleError)
  })
})
