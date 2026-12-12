'use client'

import { ConceptDiagram } from '@/components/concept-diagram'
import type { RephrasingRecord } from '@/domain/rephrase'

/** S1: the idea in plain language, with the concept diagram, glossary and assumptions. */
export function RephraseView({ rephrasing }: { rephrasing: RephrasingRecord }) {
  return (
    <section className="flex flex-col gap-4 rounded-xl border p-5">
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Your idea, in plain language</h2>
        <span className={`rounded-full px-2 py-0.5 text-xs ${rephrasing.confirmed ? 'bg-green-100 text-green-900' : 'bg-muted text-muted-foreground'}`}>
          {rephrasing.confirmed ? 'Confirmed' : `Version ${rephrasing.attempts}, not confirmed yet`}
        </span>
      </header>
      <p className="whitespace-pre-line">{rephrasing.plainLanguage}</p>
      <ConceptDiagram rephrasing={rephrasing} />
      {rephrasing.glossary.length > 0 && (
        <div>
          <h3 className="mb-1 text-sm font-semibold">Terms</h3>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
            {rephrasing.glossary.map((g) => (
              <div key={g.term} className="contents">
                <dt className="font-medium">{g.term}</dt>
                <dd className="text-muted-foreground">{g.definition}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {rephrasing.assumptions.length > 0 && (
        <div>
          <h3 className="mb-1 text-sm font-semibold">What I assumed</h3>
          <ul className="list-disc pl-5 text-sm text-muted-foreground">
            {rephrasing.assumptions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
