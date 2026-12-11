import { diffWords } from 'diff'
import { renderSections, type SpecData } from './render-spec'

/** Fields compared per row type. Everything else (timestamps, history) is bookkeeping. */
const CARD_FIELDS = ['type', 'title', 'body', 'status', 'stale', 'confidence', 'sourceIds'] as const
const LINK_FIELDS = ['fromCardId', 'toCardId', 'relation'] as const
const EXPERIMENT_FIELDS = ['order', 'name', 'purpose', 'design'] as const

export type FieldChange = { field: string; before: unknown; after: unknown }
export type RowChange<T> = { id: string; before: T; after: T; changes: FieldChange[] }
export type TableDiff<T> = { added: T[]; removed: T[]; changed: RowChange<T>[] }

export type SpecDiff = {
  cards: TableDiff<SpecData['cards'][number]>
  links: TableDiff<SpecData['links'][number]>
  experiments: TableDiff<SpecData['experiments'][number]>
  sections: SectionDiff[]
  isEmpty: boolean
}

export type TextPart = { text: string; kind: 'same' | 'added' | 'removed' }
export type SectionDiff = { section: string; changed: boolean; parts: TextPart[] }

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

/** Structured diff of two row lists, matched by stable id. */
export function diffTable<T extends { id: string }>(
  before: T[],
  after: T[],
  fields: readonly (keyof T & string)[],
): TableDiff<T> {
  const beforeById = new Map(before.map((row) => [row.id, row]))
  const afterById = new Map(after.map((row) => [row.id, row]))

  const added = after.filter((row) => !beforeById.has(row.id))
  const removed = before.filter((row) => !afterById.has(row.id))
  const changed: RowChange<T>[] = []

  for (const row of after) {
    const old = beforeById.get(row.id)
    if (!old) continue
    const changes = fields
      .filter((field) => !sameValue(old[field], row[field]))
      .map((field) => ({ field, before: old[field], after: row[field] }))
    if (changes.length) changed.push({ id: row.id, before: old, after: row, changes })
  }
  return { added, removed, changed }
}

/** Word-level text diff of each rendered Markdown section. */
export function diffSections(before: SpecData, after: SpecData): SectionDiff[] {
  const b = new Map(renderSections(before).map((s) => [s.title, s.markdown]))
  const a = new Map(renderSections(after).map((s) => [s.title, s.markdown]))
  const titles = [...new Set([...b.keys(), ...a.keys()])]

  return titles.map((section) => {
    const parts = diffWords(b.get(section) ?? '', a.get(section) ?? '').map((p) => ({
      text: p.value,
      kind: p.added ? ('added' as const) : p.removed ? ('removed' as const) : ('same' as const),
    }))
    return { section, changed: parts.some((p) => p.kind !== 'same'), parts }
  })
}

const tableEmpty = (t: TableDiff<unknown>) => !t.added.length && !t.removed.length && !t.changed.length

export function diffSpecs(before: SpecData, after: SpecData): SpecDiff {
  const cards = diffTable(before.cards, after.cards, CARD_FIELDS)
  const links = diffTable(before.links, after.links, LINK_FIELDS)
  const experiments = diffTable(before.experiments, after.experiments, EXPERIMENT_FIELDS)
  const sections = diffSections(before, after)
  return {
    cards,
    links,
    experiments,
    sections,
    isEmpty: tableEmpty(cards) && tableEmpty(links) && tableEmpty(experiments),
  }
}
