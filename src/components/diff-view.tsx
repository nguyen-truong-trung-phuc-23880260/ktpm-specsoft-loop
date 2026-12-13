import { diffWords } from 'diff'
import type { SpecDiff } from '@/domain/diff'
import type { Card } from '@/domain/schemas'

/** What differs between two versions: cards, links, and the changed parts of the rendered spec. */

const show = (value: unknown) => (value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value))

function Words({ parts }: { parts: { text: string; kind: 'same' | 'added' | 'removed' }[] }) {
  return parts.map((p, i) => {
    if (p.kind === 'added') return <ins key={i} className="bg-green-100 text-green-900 no-underline">{p.text}</ins>
    if (p.kind === 'removed') return <del key={i} className="bg-red-100 text-red-900">{p.text}</del>
    return <span key={i}>{p.text}</span>
  })
}

function textParts(before: string, after: string) {
  return diffWords(before, after).map((p) => ({ text: p.value, kind: p.added ? ('added' as const) : p.removed ? ('removed' as const) : ('same' as const) }))
}

/** `data` is shown field by field, so only the fields that differ are listed. */
function fieldChanges(changes: SpecDiff['cards']['changed'][number]['changes']) {
  return changes.flatMap(({ field, before, after }) => {
    if (field !== 'data') return [{ field, before: show(before), after: show(after) }]
    const [a, b] = [(before ?? {}) as Record<string, unknown>, (after ?? {}) as Record<string, unknown>]
    return [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]))
      .map((key) => ({ field: key, before: show(a[key]), after: show(b[key]) }))
  })
}

const CONTENT = new Set(['key', 'type', 'title', 'body', 'data'])

function CardText({ card, tone, label }: { card: Card; tone: string; label: string }) {
  return (
    <li className={`rounded-md border p-2 ${tone}`}>
      <span className="font-medium">
        {label} {card.key} {card.title}
      </span>
      {card.body && <p className="whitespace-pre-line">{card.body}</p>}
    </li>
  )
}

export function DiffView({ diff, keys }: { diff: SpecDiff; keys: Map<string, string> }) {
  const content = diff.cards.changed.filter((c) => c.changes.some((f) => CONTENT.has(f.field)))
  const marks = diff.cards.changed.filter((c) => !content.includes(c))
  const sections = diff.sections.filter((s) => s.changed)
  const link = (l: { fromCardId: string; toCardId: string; relation: string }) =>
    `${keys.get(l.fromCardId) ?? '?'} ${l.relation.replace('_', ' ')} ${keys.get(l.toCardId) ?? '?'}`

  if (diff.isEmpty && !sections.length) return <p className="text-sm text-muted-foreground">The two versions are the same.</p>

  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-muted-foreground">
        {content.length} cards changed, {diff.cards.added.length} added, {diff.cards.removed.length} removed; {diff.links.added.length} links added, {diff.links.removed.length} removed.
      </p>
      <ul className="flex flex-col gap-2">
        {diff.cards.added.map((c) => (
          <CardText key={c.id} card={c} label="Added" tone="border-green-300" />
        ))}
        {diff.cards.removed.map((c) => (
          <CardText key={c.id} card={c} label="Removed" tone="border-red-300" />
        ))}
        {content.map((c) => (
          <li key={c.id} className="rounded-md border p-2">
            <span className="font-medium">
              Changed {c.after.key} {c.after.title}
            </span>
            <dl className="flex flex-col gap-1">
              {fieldChanges(c.changes).map((f) => (
                <div key={f.field}>
                  <dt className="text-xs text-muted-foreground">{f.field}</dt>
                  <dd className="whitespace-pre-wrap break-words">
                    <Words parts={textParts(f.before, f.after)} />
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      {(diff.links.added.length > 0 || diff.links.removed.length > 0) && (
        <ul className="flex flex-col gap-1 font-mono text-xs">
          {diff.links.added.map((l) => (
            <li key={l.id} className="text-green-800">+ {link(l)}</li>
          ))}
          {diff.links.removed.map((l) => (
            <li key={l.id} className="text-red-800">- {link(l)}</li>
          ))}
        </ul>
      )}
      {marks.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Only marks changed on: {marks.map((c) => `${c.after.key} (${fieldChanges(c.changes).map((f) => `${f.field} ${f.before} → ${f.after}`).join(', ')})`).join('; ')}
        </p>
      )}
      {sections.length > 0 && (
        <details>
          <summary className="cursor-pointer">Changed text of the specification ({sections.map((s) => s.section).join(', ')})</summary>
          {sections.map((s) => (
            <section key={s.section} className="mt-2">
              <h4 className="font-semibold">{s.section}</h4>
              <p className="whitespace-pre-wrap break-words">
                <Words parts={s.parts} />
              </p>
            </section>
          ))}
        </details>
      )}
    </div>
  )
}

/** Card keys by id, from both sides, so removed cards can still be named. */
export function keysOf(diff: SpecDiff, cards: Card[] = []): Map<string, string> {
  return new Map([...cards, ...diff.cards.removed, ...diff.cards.added, ...diff.cards.changed.map((c) => c.after)].map((c) => [c.id, c.key]))
}
