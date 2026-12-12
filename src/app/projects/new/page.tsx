'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { Resources } from '@/domain/schemas'

type Platform = NonNullable<Resources['platforms']>[number]

const PLATFORMS: { id: Platform; label: string }[] = [
  { id: 'web', label: 'Web' },
  { id: 'ios', label: 'iOS' },
  { id: 'android', label: 'Android' },
  { id: 'desktop', label: 'Desktop' },
  { id: 'other', label: 'Other' },
]

const NUMBER_FIELDS = [
  { id: 'teamSize', label: 'Team size (people)', min: 1, step: 1 },
  { id: 'hoursPerWeekEach', label: 'Hours a week, each person', min: 0.5, step: 0.5 },
  { id: 'deadlineWeeks', label: 'Deadline (weeks)', min: 0.5, step: 0.5 },
  { id: 'monthlyBudgetUsd', label: 'Monthly budget for running the app ($)', min: 0, step: 'any' },
] as const

const INPUT = 'rounded-md border bg-background p-2 font-normal'

export default function NewProjectPage() {
  const router = useRouter()
  const [title, setTitle] = useState('')
  const [ideaText, setIdeaText] = useState('')
  const [numbers, setNumbers] = useState<Partial<Record<(typeof NUMBER_FIELDS)[number]['id'], string>>>({})
  const [platforms, setPlatforms] = useState<Platform[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function create() {
    setBusy(true)
    setError(null)
    // Only what was filled in is sent: an empty field is "not stated", not zero.
    const resources: Resources = Object.fromEntries(Object.entries(numbers).flatMap(([k, v]) => (v ? [[k, Number(v)]] : [])))
    if (platforms.length) resources.platforms = platforms
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title, ideaText, resources: Object.keys(resources).length ? resources : undefined }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      setError(body.error ?? 'Could not create the project.')
      setBusy(false)
      return
    }
    router.push(`/projects/${body.id}`)
  }

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">New idea</h1>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void create()
        }}
      >
        <label className="flex flex-col gap-1 text-sm font-medium">
          Title
          <input className="rounded-md border bg-background p-2 font-normal" value={title} onChange={(e) => setTitle(e.target.value)} required />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Your app idea
          <textarea className="min-h-32 rounded-md border bg-background p-2 font-normal" value={ideaText} onChange={(e) => setIdeaText(e.target.value)} required />
        </label>
        <fieldset className="flex flex-col gap-3 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">Your resources (optional)</legend>
          <p className="text-sm text-muted-foreground">A field you leave empty may lead to a question later.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {NUMBER_FIELDS.map((f) => (
              <label key={f.id} className="flex flex-col justify-end gap-1 text-sm font-medium">
                {f.label}
                <input type="number" min={f.min} step={f.step} className={INPUT} value={numbers[f.id] ?? ''} onChange={(e) => setNumbers({ ...numbers, [f.id]: e.target.value })} />
              </label>
            ))}
          </div>
          <div role="group" aria-label="Platforms" className="flex flex-wrap items-center gap-3 text-sm">
            <span className="font-medium">Platforms</span>
            {PLATFORMS.map((p) => (
              <label key={p.id} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={platforms.includes(p.id)}
                  onChange={(e) => setPlatforms(e.target.checked ? [...platforms, p.id] : platforms.filter((x) => x !== p.id))}
                />
                {p.label}
              </label>
            ))}
          </div>
        </fieldset>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div>
          <Button type="submit" disabled={busy}>
            {busy ? 'Creating…' : 'Create project'}
          </Button>
        </div>
      </form>
    </main>
  )
}
