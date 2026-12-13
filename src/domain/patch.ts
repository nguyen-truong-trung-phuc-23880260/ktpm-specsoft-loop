import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { CardData, parseCardData } from './card-data'
import { dependentsOfChange, type DependencyLink } from './dependencies'
import { CardType, LinkRelation, type Card } from './schemas'

/** What chat and the revision stage propose, and what code applies (planning/03-data-model.md). */

const Data = z.record(z.string(), z.unknown())

export const PatchOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add_card'), ref: z.string().min(1), type: CardType, title: z.string().trim().min(1), body: z.string(), data: Data.optional() }),
  z.object({ op: z.literal('update_card'), cardId: z.string(), title: z.string().trim().min(1).optional(), body: z.string().optional(), data: Data.optional() }),
  z.object({ op: z.literal('remove_card'), cardId: z.string() }),
  z.object({ op: z.literal('add_link'), from: z.string(), to: z.string(), relation: LinkRelation }), // a card id or an add_card ref
  z.object({ op: z.literal('remove_link'), linkId: z.string() }),
])
export type PatchOp = z.infer<typeof PatchOp>
export const SpecPatch = z.object({ ops: z.array(PatchOp).min(1).max(20) })
export type SpecPatch = z.infer<typeof SpecPatch>

export type PatchState = { cards: Card[]; links: (DependencyLink & { id: string })[] }

/** Lets a patch name cards by key ("FR-3"), as the chat does, and stores ids. */
export function resolvePatch(cards: Card[], patch: SpecPatch): SpecPatch {
  const byKey = new Map(cards.map((c) => [c.key.toUpperCase(), c.id]))
  const id = (ref: string) => byKey.get(ref.trim().toUpperCase()) ?? ref
  return {
    ops: patch.ops.map((op) => {
      if (op.op === 'update_card' || op.op === 'remove_card') return { ...op, cardId: id(op.cardId) }
      if (op.op === 'add_link') return { ...op, from: id(op.from), to: id(op.to) }
      return op
    }),
  }
}

/** The data a new card gets: features and constraints have a neutral default. */
export function newCardData(type: CardType, data: Record<string, unknown> | undefined): unknown {
  if (type === 'feature') return parseCardData(type, { priority: 'undecided', ...data })
  if (type === 'constraint') return parseCardData(type, { category: 'other', ...data })
  return parseCardData(type, data)
}

/** The data after an update: the given fields replace the current ones, the others stay. */
export function updatedCardData(card: Pick<Card, 'type' | 'data'>, data: Record<string, unknown>): unknown {
  return parseCardData(card.type, { ...(card.data as object | undefined), ...data })
}

/** Field names of `data` that this card type does not have; zod would drop them silently. */
function unknownFields(type: CardType, data: Record<string, unknown> | undefined): string[] {
  if (!data || !(type in CardData)) return []
  const shape = CardData[type as keyof typeof CardData].shape
  return Object.keys(data).filter((k) => !(k in shape))
}

function dataProblem(type: CardType, given: Record<string, unknown> | undefined, parse: () => unknown): string | null {
  const unknown = unknownFields(type, given)
  if (unknown.length) return `a ${type} card has no data field ${unknown.join(', ')}`
  try {
    parse()
    return null
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error
    if (!(type in CardData)) return `a ${type} card has no data; leave it out`
    return `data does not fit a ${type} card (${error.issues.map((i) => `${i.path.join('.') || 'data'}: ${i.message}`).join('; ')})`
  }
}

/** Why the patch cannot be applied to this spec; empty when it can. */
export function checkPatch(state: PatchState, patch: SpecPatch): string[] {
  const problems: string[] = []
  const byId = new Map(state.cards.map((c) => [c.id, c]))
  const refs = new Set<string>()
  const removed = new Set(patch.ops.flatMap((o) => (o.op === 'remove_card' ? [o.cardId] : [])))
  const touched = new Set<string>()
  const linked = new Set(state.links.map((l) => `${l.fromCardId} ${l.relation} ${l.toCardId}`))

  for (const [i, op] of patch.ops.entries()) {
    if (op.op !== 'add_card') continue
    if (refs.has(op.ref) || byId.has(op.ref)) problems.push(`Operation ${i + 1}: the ref "${op.ref}" is already used`)
    refs.add(op.ref)
  }
  const exists = (id: string) => (byId.has(id) && !removed.has(id)) || refs.has(id)

  for (const [i, op] of patch.ops.entries()) {
    const fail = (reason: string) => problems.push(`Operation ${i + 1} (${op.op}): ${reason}`)
    if (op.op === 'add_card') {
      const problem = dataProblem(op.type, op.data, () => newCardData(op.type, op.data))
      if (problem) fail(problem)
    } else if (op.op === 'update_card' || op.op === 'remove_card') {
      const card = byId.get(op.cardId)
      if (!card) {
        fail(`there is no card "${op.cardId}"`)
        continue
      }
      if (touched.has(card.id)) fail(`${card.key} is changed twice; use one operation per card`)
      touched.add(card.id)
      if (op.op !== 'update_card') continue
      if (op.title === undefined && op.body === undefined && op.data === undefined) fail('nothing to change')
      if (op.data) {
        const problem = dataProblem(card.type, op.data, () => updatedCardData(card, op.data!))
        if (problem) fail(problem)
      }
    } else if (op.op === 'add_link') {
      for (const end of [op.from, op.to]) if (!exists(end)) fail(`there is no card "${end}"`)
      if (op.from === op.to) fail('a card cannot link to itself')
      const signature = `${op.from} ${op.relation} ${op.to}`
      if (linked.has(signature)) fail('this link already exists')
      linked.add(signature)
    } else if (!state.links.some((l) => l.id === op.linkId)) {
      fail(`there is no link "${op.linkId}"`)
    }
  }
  return problems
}

export type FieldView = { field: string; before: string; after: string }
export type ChangeView =
  | { kind: 'add'; cardType: CardType; title: string; body: string; data?: string }
  | { kind: 'update'; key: string; title: string; fields: FieldView[] }
  | { kind: 'remove'; key: string; title: string; body: string }
  | { kind: 'link'; action: 'add' | 'remove'; from: string; to: string; relation: string }

/** What the user reads before deciding: every change before and after, and what else it touches. */
export type PatchPreview = { changes: ChangeView[]; alsoAffects: string[]; further: number }

const text = (value: unknown): string => (value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value))

/** Only for a patch that passed `checkPatch`. Updates that change nothing are left out. */
export function previewPatch(state: PatchState, patch: SpecPatch): PatchPreview {
  const byId = new Map(state.cards.map((c) => [c.id, c]))
  const added = new Map(patch.ops.flatMap((o) => (o.op === 'add_card' ? [[o.ref, o.title] as const] : [])))
  const name = (id: string) => byId.get(id)?.key ?? `new: ${added.get(id) ?? id}`

  const changes: ChangeView[] = []
  const changedIds: string[] = []
  for (const op of patch.ops) {
    if (op.op === 'add_card') {
      const data = newCardData(op.type, op.data)
      changes.push({ kind: 'add', cardType: op.type, title: op.title, body: op.body, data: data === undefined ? undefined : text(data) })
    } else if (op.op === 'update_card') {
      const card = byId.get(op.cardId)!
      const fields: FieldView[] = []
      for (const field of ['title', 'body'] as const) {
        const after = op[field]
        if (after !== undefined && after !== card[field]) fields.push({ field, before: card[field], after })
      }
      if (op.data) {
        const next = updatedCardData(card, op.data) as Record<string, unknown>
        const current = (card.data ?? {}) as Record<string, unknown>
        for (const field of Object.keys(op.data)) {
          if (!isDeepStrictEqual(current[field], next[field])) fields.push({ field, before: text(current[field]), after: text(next[field]) })
        }
      }
      if (!fields.length) continue
      changedIds.push(card.id)
      changes.push({ kind: 'update', key: card.key, title: card.title, fields })
    } else if (op.op === 'remove_card') {
      const card = byId.get(op.cardId)!
      changedIds.push(card.id)
      changes.push({ kind: 'remove', key: card.key, title: card.title, body: card.body })
    } else if (op.op === 'add_link') {
      changes.push({ kind: 'link', action: 'add', from: name(op.from), to: name(op.to), relation: op.relation })
    } else {
      const link = state.links.find((l) => l.id === op.linkId)!
      changes.push({ kind: 'link', action: 'remove', from: name(link.fromCardId), to: name(link.toCardId), relation: link.relation })
    }
  }
  const { direct, further } = dependentsOfChange(state.links, changedIds)
  return { changes, alsoAffects: direct.flatMap((id) => byId.get(id)?.key ?? []), further }
}
