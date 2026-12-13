'use client'

import { diffWords } from 'diff'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProposalView } from '@/chat/proposals'
import type { ChatEvent } from '@/chat/service'
import { Button } from '@/components/ui/button'
import type { ChatFocus, ChatMessageView } from '@/db/repo/chat'
import type { ChangeView } from '@/domain/patch'
import { readEvents, splitCardKeys } from '@/lib/chat-text'

export type AnswerSuggestion = Extract<ChatEvent, { type: 'answer-suggestion' }>

const STATUS_STYLE: Record<ProposalView['status'], { label: string; tone: string }> = {
  pending: { label: 'pending', tone: 'bg-amber-100 text-amber-900' },
  accepted: { label: 'accepted', tone: 'bg-green-100 text-green-900' },
  rejected: { label: 'rejected', tone: 'bg-muted text-muted-foreground' },
  superseded: { label: 'outdated', tone: 'bg-muted text-muted-foreground' },
}

/** Plain text only: no HTML and no images, so text from a model or a web page cannot load anything. */
function Reply({ text, keys }: { text: string; keys: Set<string> }) {
  return (
    <p className="whitespace-pre-wrap break-words text-sm">
      {splitCardKeys(text, keys).map((part, i) =>
        part.key ? (
          <a key={i} href={`#card-${part.key}`} className="font-medium underline underline-offset-2">
            {part.text}
          </a>
        ) : (
          part.text
        ),
      )}
    </p>
  )
}

/** Before and after in one text: removed words are struck through, added ones underlined. */
function WordDiff({ before, after }: { before: string; after: string }) {
  return (
    <span className="whitespace-pre-wrap break-words">
      {diffWords(before, after).map((part, i) =>
        part.added ? (
          <ins key={i} className="bg-green-100 text-green-900">
            {part.value}
          </ins>
        ) : part.removed ? (
          <del key={i} className="bg-red-100 text-red-900">
            {part.value}
          </del>
        ) : (
          <span key={i}>{part.value}</span>
        ),
      )}
    </span>
  )
}

function Change({ change }: { change: ChangeView }) {
  if (change.kind === 'update') {
    return (
      <li className="flex flex-col gap-1">
        <span className="font-medium">
          Change {change.key} {change.title}
        </span>
        {change.fields.map((f) => (
          <span key={f.field}>
            <span className="text-xs uppercase text-muted-foreground">{f.field}: </span>
            <WordDiff before={f.before} after={f.after} />
          </span>
        ))}
      </li>
    )
  }
  if (change.kind === 'add') {
    return (
      <li className="flex flex-col gap-1">
        <span className="font-medium">
          Add {change.cardType.replace(/_/g, ' ')}: {change.title}
        </span>
        {change.body && <span className="break-words">{change.body}</span>}
        {change.data && <code className="break-all text-xs text-muted-foreground">{change.data}</code>}
      </li>
    )
  }
  if (change.kind === 'remove') {
    return (
      <li className="flex flex-col gap-1">
        <span className="font-medium">
          Remove {change.key} {change.title}
        </span>
        <del className="break-words text-muted-foreground">{change.body}</del>
      </li>
    )
  }
  return (
    <li>
      {change.action === 'add' ? 'Link' : 'Unlink'}: {change.from} {change.relation.replace(/_/g, ' ')} {change.to}
    </li>
  )
}

function Proposal({ proposal, blocked, onDecide }: { proposal: ProposalView; blocked: string | null; onDecide: (action: 'accept' | 'reject') => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const status = STATUS_STYLE[proposal.status]
  const { changes, alsoAffects, further } = proposal.preview
  const decide = (action: 'accept' | 'reject') => {
    setBusy(true)
    void onDecide(action).finally(() => setBusy(false))
  }
  return (
    <article className="flex flex-col gap-2 rounded-lg border p-3 text-sm" aria-label={`Proposed change: ${proposal.summary}`}>
      <header className="flex items-start justify-between gap-2">
        <h4 className="font-semibold">{proposal.summary}</h4>
        <span className={`rounded-full px-2 py-0.5 text-xs ${status.tone}`}>{status.label}</span>
      </header>
      <p className="text-muted-foreground">{proposal.reason}</p>
      <ul className="flex flex-col gap-2 border-l-2 pl-3">
        {changes.map((change, i) => (
          <Change key={i} change={change} />
        ))}
      </ul>
      {alsoAffects.length > 0 && (
        <p className="text-xs text-muted-foreground">
          May also affect: {alsoAffects.join(', ')}
          {further > 0 && ` (and ${further} more further on)`}
        </p>
      )}
      {proposal.status === 'pending' && (
        <>
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={busy || blocked !== null} onClick={() => decide('accept')}>
              Accept
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => decide('reject')}>
              Reject
            </Button>
          </div>
          {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}
        </>
      )}
    </article>
  )
}

/**
 * The chat beside every step (planning/07-ui.md, "ChatPanel"). Replies stream in; a proposed change
 * shows before and after, and only the Accept button applies it.
 */
export function ChatPanel({
  projectId,
  refreshKey,
  cards,
  focus,
  focusRequest,
  onClearFocus,
  blocked,
  questionPending,
  onSuggestion,
}: {
  projectId: string
  /** Changes when the project's data changed: the conversation is read again. */
  refreshKey: number
  cards: { id: string; key: string; title: string }[]
  focus: ChatFocus | null
  /** Changes when the user asks about something: the input gets the cursor. */
  focusRequest: number
  onClearFocus: () => void
  /** Why a proposal cannot be accepted now. */
  blocked: string | null
  questionPending: boolean
  onSuggestion: (suggestion: AnswerSuggestion) => void
}) {
  const [messages, setMessages] = useState<ChatMessageView[]>([])
  const [proposals, setProposals] = useState<ProposalView[]>([])
  const [live, setLive] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const stop = useRef<AbortController | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}/chat`)
    if (!res.ok) return setError('Could not read the conversation.')
    const body = (await res.json()) as { messages: ChatMessageView[]; proposals: ProposalView[] }
    setMessages(body.messages)
    setProposals(body.proposals)
  }, [projectId])

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0)
    return () => clearTimeout(timer)
  }, [load, refreshKey])

  useEffect(() => {
    if (focusRequest) input.current?.focus()
  }, [focusRequest])

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight })
  }, [messages, live, proposals])

  async function send(text: string) {
    const message = text.trim()
    if (!message || live !== null) return
    const controller = new AbortController()
    stop.current = controller
    setError(null)
    setDraft('')
    setLive('')
    setMessages((m) => [...m, { id: 'sending', role: 'user', content: message, focus, interrupted: false, createdAt: '' }])

    let failed: string | null = null
    try {
      const res = await fetch(`/api/projects/${projectId}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, focus: focus ?? undefined }),
        signal: controller.signal,
      })
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? `Request failed (${res.status})`)

      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        const read = readEvents(buffer + value)
        buffer = read.rest
        for (const event of read.events as ChatEvent[]) {
          if (event.type === 'text') setLive((t) => (t ?? '') + event.delta)
          else if (event.type === 'proposal') setProposals((all) => [...all.filter((p) => p.id !== event.proposal.id), event.proposal])
          else if (event.type === 'answer-suggestion') onSuggestion(event)
          else if (event.type === 'error') failed = event.message
        }
      }
    } catch (e) {
      // Stop ends the request; the server keeps the text so far.
      if (controller.signal.aborted) await new Promise((r) => setTimeout(r, 500))
      else failed = e instanceof Error ? e.message : String(e)
    }
    if (failed) {
      setError(failed)
      setDraft((d) => d || message) // the typed message is not lost
    }
    await load()
    setLive(null)
    stop.current = null
  }

  async function decide(id: string, action: 'accept' | 'reject') {
    setError(null)
    const res = await fetch(`/api/projects/${projectId}/proposals/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    })
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? `Request failed (${res.status})`)
    await load()
  }

  const keys = new Set(cards.map((c) => c.key))
  const focusCard = cards.find((c) => c.id === focus?.cardId)
  const saved = new Set(messages.map((m) => m.id))
  const proposal = (p: ProposalView) => <Proposal key={p.id} proposal={p} blocked={blocked} onDecide={(action) => decide(p.id, action)} />
  const starters = questionPending
    ? ['Explain this question', 'What would you answer, and why?']
    : ['What is missing in my idea?', 'What would you cut to finish earlier?']

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 rounded-xl border bg-card p-3 text-card-foreground">
      <h2 className="text-lg font-semibold">Chat</h2>

      <div ref={list} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto" aria-live="polite">
        {messages.length === 0 && live === null && (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-muted-foreground">Ask about your project, or describe a change. Nothing changes until you accept it.</p>
            {starters.map((s) => (
              <Button key={s} type="button" size="sm" variant="outline" onClick={() => void send(s)}>
                {s}
              </Button>
            ))}
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className="flex flex-col gap-2">
            <div className={m.role === 'user' ? 'ml-6 rounded-lg bg-muted p-2' : 'mr-2'}>
              <span className="text-xs font-semibold text-muted-foreground">{m.role === 'user' ? 'You' : 'Assistant'}</span>
              <Reply text={m.content} keys={keys} />
              {m.interrupted && <span className="text-xs text-muted-foreground">(stopped)</span>}
            </div>
            {proposals.filter((p) => p.messageId === m.id).map(proposal)}
          </div>
        ))}
        {live !== null && (
          <div className="mr-2">
            <span className="text-xs font-semibold text-muted-foreground">Assistant</span>
            {live ? <Reply text={live} keys={keys} /> : <p className="text-sm text-muted-foreground">Thinking…</p>}
          </div>
        )}
        {proposals.filter((p) => !p.messageId || !saved.has(p.messageId)).map(proposal)}
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {focus && (
        <p className="flex items-center justify-between gap-2 rounded-md bg-muted px-2 py-1 text-xs">
          <span className="truncate">About: {focusCard ? `${focusCard.key} ${focusCard.title}` : 'the open question'}</span>
          <button type="button" aria-label="Stop asking about this" className="cursor-pointer" onClick={onClearFocus}>
            ×
          </button>
        </p>
      )}

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void send(draft)
        }}
      >
        <textarea
          ref={input}
          className="min-h-20 w-full rounded-md border bg-background p-2 text-sm"
          aria-label="Message"
          placeholder="Ask, or describe a change…"
          maxLength={4000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send(draft)
            }
          }}
        />
        <div className="flex justify-end">
          {live === null ? (
            <Button type="submit" size="sm" disabled={!draft.trim()}>
              Send
            </Button>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={() => stop.current?.abort()}>
              Stop
            </Button>
          )}
        </div>
      </form>
    </div>
  )
}
