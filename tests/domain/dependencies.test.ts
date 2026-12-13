import { describe, expect, it } from 'vitest'
import { dependentsOfChange, makesFeasibilityStale, makesResearchStale } from '@/domain/dependencies'

const link = (fromCardId: string, relation: string, toCardId: string) => ({ fromCardId, relation, toCardId })

describe('staleness', () => {
  // feature addresses problem; requirement refines feature; component implements it; the component
  // uses an entity; a task delivers the requirement; the task is part of a milestone.
  const links = [
    link('F', 'addresses', 'P'),
    link('G', 'measured_by', 'M'),
    link('FR', 'refines', 'F'),
    link('FR', 'implemented_by', 'CMP'),
    link('CMP', 'uses', 'ENT'),
    link('FR', 'delivered_by', 'TASK'),
    link('TASK', 'part_of', 'MS'),
    link('F', 'conflicts_with', 'C'),
  ]

  it('marks only the direct dependents, in the direction of each relation, and counts the rest', () => {
    expect(dependentsOfChange(links, ['P'])).toEqual({ direct: ['F'], further: 3 }) // FR, then CMP and TASK
    expect(dependentsOfChange(links, ['F']).direct).toEqual(['FR'])
    expect(dependentsOfChange(links, ['G']).direct).toEqual(['M'])
    expect(dependentsOfChange(links, ['FR']).direct).toEqual(['CMP', 'TASK'])
    expect(dependentsOfChange(links, ['ENT']).direct).toEqual(['CMP'])
  })

  it('does not spread against a relation, through part_of or conflicts_with, or to a changed card', () => {
    expect(dependentsOfChange(links, ['M', 'CMP', 'TASK', 'MS', 'C']).direct).toEqual([])
    expect(dependentsOfChange(links, ['P', 'F']).direct).toEqual(['FR'])
  })

  it('knows which results that are not cards go stale', () => {
    expect(makesResearchStale(['feature', 'target_user'])).toBe(true)
    expect(makesResearchStale(['feature'])).toBe(false)
    expect(makesFeasibilityStale(['constraint'])).toBe(true)
    expect(makesFeasibilityStale(['goal'])).toBe(false)
  })
})
